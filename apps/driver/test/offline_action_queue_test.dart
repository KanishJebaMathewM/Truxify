import 'dart:async';
import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:truxify_driver/services/api_client.dart';
import 'package:truxify_driver/services/local_db_service.dart';
import 'package:truxify_driver/services/offline_action_queue.dart';
import 'package:truxify_driver/widgets/pending_sync_indicator.dart';

class MockApiClient extends Mock implements ApiClient {}

Future<Database> _openTestDb(String dbPath) {
  return databaseFactoryFfi.openDatabase(
    dbPath,
    options: OpenDatabaseOptions(
      version: 1,
      onCreate: (db, _) async {
        await LocalDbService.createOfflineActionQueueTable(db);
      },
    ),
  );
}

void main() {
  setUpAll(() {
    sqfliteFfiInit();
    databaseFactory = databaseFactoryFfi;
  });

  late Directory tempDir;
  late String dbPath;
  late Database db;
  late MockApiClient mockApiClient;
  late List<ConnectivityResult> currentConnectivity;
  late StreamController<List<ConnectivityResult>> connectivityController;
  late int clockMs;
  late int idSeq;

  OfflineActionQueue createQueue({Database? overrideDb}) {
    final targetDb = overrideDb ?? db;
    return OfflineActionQueue(
      apiClient: mockApiClient,
      databaseProvider: () async => targetDb,
      connectivityStream: connectivityController.stream,
      connectivityChecker: () async => currentConnectivity,
      idGenerator: () => 'idem-key-${++idSeq}',
      clock: () => DateTime.fromMillisecondsSinceEpoch(clockMs += 1000),
    );
  }

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('truxify_offline_queue_');
    dbPath = p.join(tempDir.path, 'test_offline_queue.db');
    db = await _openTestDb(dbPath);
    mockApiClient = MockApiClient();
    currentConnectivity = [ConnectivityResult.wifi];
    connectivityController =
        StreamController<List<ConnectivityResult>>.broadcast();
    clockMs = 1700000000000;
    idSeq = 0;

    when(
      () => mockApiClient.post(
        any(),
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer((_) async => {'success': true});

    when(
      () => mockApiClient.patch(
        any(),
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer((_) async => {'success': true});

    when(
      () => mockApiClient.put(
        any(),
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer((_) async => {'success': true});
  });

  tearDown(() async {
    await connectivityController.close();
    if (db.isOpen) {
      await db.close();
    }
    if (tempDir.existsSync()) {
      await tempDir.delete(recursive: true);
    }
  });

  group('OfflineActionQueue', () {
    test('persists queued actions across app restart with original order and keys',
        () async {
      final queue1 = createQueue();
      await queue1.initialize();

      await queue1.queueStatusUpdate(tripId: 'trip-1', status: 'arriving');
      await queue1.queueTripNote(tripId: 'trip-1', note: 'Gate 3');
      await queue1.queueLocationPing(
        driverId: 'drv-1',
        lat: 19.076,
        lng: 72.877,
        tripId: 'trip-1',
      );
      expect(queue1.pendingCount, 3);
      final keysBeforeRestart =
          queue1.items.map((e) => e.idempotencyKey).toList();

      // Simulate app restart: close DB and open a fresh queue instance.
      await db.close();
      db = await _openTestDb(dbPath);

      final queue2 = createQueue(overrideDb: db);
      await queue2.initialize();

      expect(queue2.pendingCount, 3);
      expect(
        queue2.items.map((e) => e.actionType).toList(),
        [
          OfflineActionType.statusUpdate,
          OfflineActionType.note,
          OfflineActionType.locationPing,
        ],
      );
      expect(
        queue2.items.map((e) => e.idempotencyKey).toList(),
        keysBeforeRestart,
      );
    });

    test('replays actions in strict FIFO order through ApiClient', () async {
      final callOrder = <String>[];

      when(
        () => mockApiClient.patch(
          any(),
          body: any(named: 'body'),
          headers: any(named: 'headers'),
          idempotencyKey: any(named: 'idempotencyKey'),
        ),
      ).thenAnswer((inv) async {
        callOrder.add('PATCH:${inv.positionalArguments[0]}:${inv.namedArguments[#idempotencyKey]}');
        return {'success': true};
      });

      when(
        () => mockApiClient.post(
          any(),
          body: any(named: 'body'),
          headers: any(named: 'headers'),
          idempotencyKey: any(named: 'idempotencyKey'),
        ),
      ).thenAnswer((inv) async {
        callOrder.add('POST:${inv.positionalArguments[0]}:${inv.namedArguments[#idempotencyKey]}');
        return {'success': true};
      });

      final queue = createQueue();
      await queue.initialize();

      await queue.queueStatusUpdate(tripId: 'trip-9', status: 'in_transit');
      await queue.queueTripNote(tripId: 'trip-9', note: 'Traffic delay');
      await queue.queueLocationPing(
        driverId: 'drv-9',
        lat: 18.52,
        lng: 73.85,
        tripId: 'trip-9',
      );

      final summary = await queue.replayPending();

      expect(summary.succeeded, 3);
      expect(summary.conflicts, 0);
      expect(queue.pendingCount, 0);
      expect(callOrder, [
        'PATCH:/api/driver/trips/trip-9/status:idem-key-1',
        'POST:/api/driver/trips/trip-9/notes:idem-key-2',
        'POST:/api/tracking/location:idem-key-3',
      ]);
    });

    test('reuses exact same idempotencyKey across retries and preserves FIFO order',
        () async {
      var patchAttempts = 0;
      final observedKeys = <String?>[];

      when(
        () => mockApiClient.patch(
          any(),
          body: any(named: 'body'),
          headers: any(named: 'headers'),
          idempotencyKey: any(named: 'idempotencyKey'),
        ),
      ).thenAnswer((inv) async {
        patchAttempts++;
        observedKeys.add(inv.namedArguments[#idempotencyKey] as String?);
        if (patchAttempts == 1) {
          throw const ApiException(503, 'Service Unavailable');
        }
        return {'success': true};
      });

      final queue = createQueue();
      await queue.initialize();

      await queue.queueStatusUpdate(tripId: 'trip-2', status: 'arriving');
      await queue.queueTripNote(tripId: 'trip-2', note: 'Parked at bay 4');

      // First replay fails on item 1; item 2 must NOT be dispatched out of order.
      final firstPass = await queue.replayPending();
      expect(firstPass.succeeded, 0);
      expect(firstPass.deferred, 2);
      expect(queue.pendingCount, 2);
      expect(queue.items.first.retryCount, 1);
      verifyNever(
        () => mockApiClient.post(
          '/api/driver/trips/trip-2/notes',
          body: any(named: 'body'),
          headers: any(named: 'headers'),
          idempotencyKey: any(named: 'idempotencyKey'),
        ),
      );

      // Second replay succeeds and reuses the exact same idempotencyKey.
      final secondPass = await queue.replayPending();
      expect(secondPass.succeeded, 2);
      expect(queue.pendingCount, 0);
      expect(observedKeys, ['idem-key-1', 'idem-key-1']);
    });

    test('marks 409/410/404 conflicts with clear message without blocking other actions',
        () async {
      when(
        () => mockApiClient.patch(
          '/api/driver/trips/cancelled-trip/status',
          body: any(named: 'body'),
          headers: any(named: 'headers'),
          idempotencyKey: any(named: 'idempotencyKey'),
        ),
      ).thenThrow(
        const ApiException(
          409,
          'Conflict',
          body: '{"message":"Trip was cancelled by customer"}',
        ),
      );

      final queue = createQueue();
      await queue.initialize();

      await queue.queueStatusUpdate(
        tripId: 'cancelled-trip',
        status: 'arriving',
      );
      await queue.queueTripNote(
        tripId: 'active-trip',
        note: 'Reached checkpoint',
      );

      final summary = await queue.replayPending();

      expect(summary.conflicts, 1);
      expect(summary.succeeded, 1);
      expect(queue.pendingCount, 0);
      expect(queue.conflictCount, 1);

      final conflict = queue.conflictItems.single;
      expect(
        conflict.conflictMessage,
        contains('Trip was cancelled by customer'),
      );

      await queue.dismissItem(conflict.id);
      expect(queue.hasPendingOrConflicts, isFalse);
    });

    test('rejects money-releasing actions from being queued offline', () async {
      final queue = createQueue();
      await queue.initialize();

      await expectLater(
        queue.enqueue(
          actionType: OfflineActionType.statusUpdate,
          method: 'POST',
          endpoint: '/api/orders/ord-123/confirm-otp',
          payload: {'otp': '123456'},
        ),
        throwsA(isA<OnlineOnlyActionException>()),
      );

      await expectLater(
        queue.enqueue(
          actionType: OfflineActionType.statusUpdate,
          method: 'POST',
          endpoint: '/api/escrow/release/ord-123',
          payload: {},
        ),
        throwsA(isA<OnlineOnlyActionException>()),
      );

      expect(queue.hasPendingOrConflicts, isFalse);
    });

    test('replays automatically when connectivity returns', () async {
      currentConnectivity = [ConnectivityResult.none];
      final queue = createQueue();
      await queue.initialize();

      await queue.queueTripNote(tripId: 'trip-auto', note: 'Weak signal note');
      expect(queue.pendingCount, 1);

      currentConnectivity = [ConnectivityResult.mobile];
      connectivityController.add([ConnectivityResult.mobile]);

      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(queue.pendingCount, 0);
    });
  });

  group('PendingSyncIndicator widget', () {
    testWidgets('shows pending count and conflict list in sheet',
        (tester) async {
      currentConnectivity = [ConnectivityResult.none];
      final queue = createQueue();
      await queue.initialize();

      await queue.queueStatusUpdate(tripId: 'trip-ui', status: 'arriving');
      await queue.queueTripNote(tripId: 'trip-ui', note: 'At weighbridge');

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PendingSyncIndicator(queue: queue),
          ),
        ),
      );
      await tester.pump();

      expect(find.text('2 actions pending sync'), findsOneWidget);

      await tester.tap(find.text('2 actions pending sync'));
      await tester.pumpAndSettle();

      expect(find.text('Queued Offline Actions'), findsOneWidget);
      expect(find.textContaining('Status: arriving'), findsOneWidget);
      expect(find.textContaining('At weighbridge'), findsOneWidget);
    });
  });
}
