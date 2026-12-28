import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:sqflite/sqflite.dart';
import 'package:uuid/uuid.dart';

import 'api_client.dart';
import 'local_db_service.dart';

/// Non-critical driver actions that can be safely queued offline and replayed
/// in order once connectivity returns.
enum OfflineActionType {
  statusUpdate,
  note,
  locationPing;

  String get dbValue {
    switch (this) {
      case OfflineActionType.statusUpdate:
        return 'status_update';
      case OfflineActionType.note:
        return 'note';
      case OfflineActionType.locationPing:
        return 'location_ping';
    }
  }

  String get displayLabel {
    switch (this) {
      case OfflineActionType.statusUpdate:
        return 'Status Update';
      case OfflineActionType.note:
        return 'Trip Note';
      case OfflineActionType.locationPing:
        return 'Location Ping';
    }
  }

  static OfflineActionType fromDb(String? value) {
    switch (value) {
      case 'note':
        return OfflineActionType.note;
      case 'location_ping':
        return OfflineActionType.locationPing;
      case 'status_update':
      default:
        return OfflineActionType.statusUpdate;
    }
  }
}

/// Lifecycle state of a queued offline action.
enum OfflineActionStatus {
  pending,
  syncing,
  conflict;

  static OfflineActionStatus fromDb(String? value) {
    switch (value) {
      case 'syncing':
        return OfflineActionStatus.syncing;
      case 'conflict':
        return OfflineActionStatus.conflict;
      case 'pending':
      default:
        return OfflineActionStatus.pending;
    }
  }
}

/// Thrown when an online-only action (such as releasing escrow or confirming
/// delivery OTP) is passed to [OfflineActionQueue].
class OnlineOnlyActionException implements Exception {
  const OnlineOnlyActionException(this.message);
  final String message;

  @override
  String toString() => 'OnlineOnlyActionException: $message';
}

/// A single persisted action in [OfflineActionQueue].
class OfflineActionItem {
  const OfflineActionItem({
    required this.id,
    required this.idempotencyKey,
    required this.actionType,
    required this.method,
    required this.endpoint,
    required this.payload,
    required this.status,
    this.conflictMessage,
    required this.retryCount,
    required this.createdAt,
    this.lastAttemptAt,
  });

  final int id;
  final String idempotencyKey;
  final OfflineActionType actionType;
  final String method;
  final String endpoint;
  final Map<String, dynamic> payload;
  final OfflineActionStatus status;
  final String? conflictMessage;
  final int retryCount;
  final DateTime createdAt;
  final DateTime? lastAttemptAt;

  String get summary {
    switch (actionType) {
      case OfflineActionType.statusUpdate:
        final s = payload['status']?.toString();
        return s != null && s.isNotEmpty ? 'Status: $s' : 'Trip status update';
      case OfflineActionType.note:
        final n = payload['note']?.toString();
        return n != null && n.isNotEmpty ? n : 'Driver note';
      case OfflineActionType.locationPing:
        final lat = payload['lat'];
        final lng = payload['lng'];
        if (lat != null && lng != null) {
          return 'GPS ($lat, $lng)';
        }
        return 'Location ping';
    }
  }

  factory OfflineActionItem.fromRow(Map<String, dynamic> row) {
    final rawPayload = row['payload'] as String? ?? '{}';
    final decoded = jsonDecode(rawPayload);
    final payloadMap =
        decoded is Map<String, dynamic> ? decoded : <String, dynamic>{};

    final lastAttemptMs = row['last_attempt_at'] as int?;
    return OfflineActionItem(
      id: row['id'] as int,
      idempotencyKey: row['idempotency_key'] as String,
      actionType: OfflineActionType.fromDb(row['action_type'] as String?),
      method: (row['method'] as String? ?? 'POST').toUpperCase(),
      endpoint: row['endpoint'] as String,
      payload: payloadMap,
      status: OfflineActionStatus.fromDb(row['status'] as String?),
      conflictMessage: row['conflict_message'] as String?,
      retryCount: row['retry_count'] as int? ?? 0,
      createdAt: DateTime.fromMillisecondsSinceEpoch(row['created_at'] as int),
      lastAttemptAt: lastAttemptMs != null
          ? DateTime.fromMillisecondsSinceEpoch(lastAttemptMs)
          : null,
    );
  }
}

/// Summary returned by [OfflineActionQueue.replayPending].
class ReplaySummary {
  const ReplaySummary({
    this.succeeded = 0,
    this.conflicts = 0,
    this.deferred = 0,
  });

  final int succeeded;
  final int conflicts;
  final int deferred;
}

/// Persistent FIFO queue for non-critical driver actions when offline.
///
/// Guarantees:
/// - **Persistence**: Backed by SQLite (`offline_action_queue` table in
///   `truxify_driver.db`) so queued actions survive app restarts.
/// - **Stable idempotency**: Generates one UUID v4 `idempotency_key` when the
///   action is first enqueued and reuses that exact key on every retry.
/// - **Shared ApiClient**: All replays go through [ApiClient] so `Authorization`
///   headers, automatic 401 token refresh, and `X-Idempotency-Key` apply.
/// - **Strict FIFO ordering**: Actions are replayed oldest-first; transient
///   failures halt the pass rather than skipping ahead.
/// - **Online-only money guard**: Rejects money-releasing endpoints such as
///   delivery OTP confirmation and escrow release.
class OfflineActionQueue extends ChangeNotifier {
  static final OfflineActionQueue instance = OfflineActionQueue();

  static const _uuid = Uuid();
  static const String table = 'offline_action_queue';

  static final RegExp _moneyReleaseEndpointPattern = RegExp(
    r'(/confirm-otp|/geofence-confirm|/escrow|/release|/payout|/withdraw)',
    caseSensitive: false,
  );

  OfflineActionQueue({
    ApiClient? apiClient,
    Future<Database> Function()? databaseProvider,
    Stream<List<ConnectivityResult>>? connectivityStream,
    Future<List<ConnectivityResult>> Function()? connectivityChecker,
    String Function()? idGenerator,
    DateTime Function()? clock,
  })  : _apiClientOverride = apiClient,
        _databaseProvider =
            databaseProvider ?? (() => LocalDbService.instance.database),
        _connectivityStreamOverride = connectivityStream,
        _connectivityChecker =
            connectivityChecker ?? (() => Connectivity().checkConnectivity()),
        _idGenerator = idGenerator ?? (() => _uuid.v4()),
        _clock = clock ?? DateTime.now;

  final ApiClient? _apiClientOverride;
  ApiClient? _lazyApiClient;
  ApiClient get _apiClient => _apiClientOverride ?? (_lazyApiClient ??= ApiClient());

  final Future<Database> Function() _databaseProvider;
  final Stream<List<ConnectivityResult>>? _connectivityStreamOverride;
  final Future<List<ConnectivityResult>> Function() _connectivityChecker;
  final String Function() _idGenerator;
  final DateTime Function() _clock;

  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;
  List<OfflineActionItem> _items = const [];
  bool _initialized = false;
  bool _isReplaying = false;
  bool _replayQueued = false;

  List<OfflineActionItem> get items => List.unmodifiable(_items);
  List<OfflineActionItem> get pendingItems => _items
      .where((item) => item.status == OfflineActionStatus.pending)
      .toList(growable: false);
  List<OfflineActionItem> get conflictItems => _items
      .where((item) => item.status == OfflineActionStatus.conflict)
      .toList(growable: false);

  int get pendingCount => pendingItems.length;
  int get conflictCount => conflictItems.length;
  bool get hasPendingOrConflicts => _items.isNotEmpty;
  bool get isReplaying => _isReplaying;

  /// Returns true if [endpoint] performs a money-releasing operation that must
  /// never be queued offline.
  static bool isMoneyReleasingEndpoint(String endpoint) {
    return _moneyReleaseEndpointPattern.hasMatch(endpoint);
  }

  /// Loads persisted items from SQLite and starts listening for connectivity
  /// restoration. Safe to call multiple times.
  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;
    await _reloadItems();

    final stream =
        _connectivityStreamOverride ?? Connectivity().onConnectivityChanged;
    _connectivitySub = stream.listen((results) {
      if (_isOnlineResults(results)) {
        unawaited(replayPending());
      }
    });
  }

  static bool _isOnlineResults(List<ConnectivityResult> results) {
    return results.isNotEmpty && !results.contains(ConnectivityResult.none);
  }

  /// Enqueues a non-critical action, generating a single stable
  /// `idempotencyKey` that is persisted and reused on every retry.
  Future<OfflineActionItem> enqueue({
    required OfflineActionType actionType,
    required String method,
    required String endpoint,
    required Map<String, dynamic> payload,
  }) async {
    if (isMoneyReleasingEndpoint(endpoint)) {
      throw const OnlineOnlyActionException(
        'Actions that release money (such as delivery OTP confirmation) '
        'require an active internet connection and cannot be queued offline.',
      );
    }

    final db = await _databaseProvider();
    final nowMs = _clock().millisecondsSinceEpoch;
    final key = _idGenerator();
    final normalizedMethod = method.toUpperCase();

    final id = await db.insert(table, {
      'idempotency_key': key,
      'action_type': actionType.dbValue,
      'method': normalizedMethod,
      'endpoint': endpoint,
      'payload': jsonEncode(payload),
      'status': OfflineActionStatus.pending.name,
      'conflict_message': null,
      'retry_count': 0,
      'created_at': nowMs,
      'last_attempt_at': null,
    });

    await _reloadItems();

    return _items.firstWhere(
      (item) => item.id == id,
      orElse: () => OfflineActionItem(
        id: id,
        idempotencyKey: key,
        actionType: actionType,
        method: normalizedMethod,
        endpoint: endpoint,
        payload: Map<String, dynamic>.from(payload),
        status: OfflineActionStatus.pending,
        retryCount: 0,
        createdAt: DateTime.fromMillisecondsSinceEpoch(nowMs),
      ),
    );
  }

  /// Convenience helper for queueing a trip status update.
  Future<OfflineActionItem> queueStatusUpdate({
    required String tripId,
    required String status,
    Map<String, dynamic>? extra,
  }) {
    return enqueue(
      actionType: OfflineActionType.statusUpdate,
      method: 'PATCH',
      endpoint: '/api/driver/trips/$tripId/status',
      payload: {
        'status': status,
        if (extra != null) ...extra,
      },
    );
  }

  /// Convenience helper for queueing a driver trip note.
  Future<OfflineActionItem> queueTripNote({
    required String tripId,
    required String note,
  }) {
    return enqueue(
      actionType: OfflineActionType.note,
      method: 'POST',
      endpoint: '/api/driver/trips/$tripId/notes',
      payload: {'note': note},
    );
  }

  /// Convenience helper for queueing a non-critical location ping.
  Future<OfflineActionItem> queueLocationPing({
    required String driverId,
    required double lat,
    required double lng,
    String? tripId,
  }) {
    return enqueue(
      actionType: OfflineActionType.locationPing,
      method: 'POST',
      endpoint: '/api/tracking/location',
      payload: {
        'driver_id': driverId,
        'lat': lat,
        'lng': lng,
        if (tripId != null) 'trip_id': tripId,
        'recorded_at': _clock().toUtc().toIso8601String(),
      },
    );
  }

  /// Replays all `'pending'` actions in strict FIFO order (`created_at ASC, id ASC`)
  /// through the shared [ApiClient] so token refresh and `X-Idempotency-Key`
  /// headers apply consistently.
  Future<ReplaySummary> replayPending() async {
    if (_isReplaying) {
      _replayQueued = true;
      return const ReplaySummary();
    }

    _isReplaying = true;
    notifyListeners();

    var succeeded = 0;
    var conflicts = 0;
    var deferred = 0;

    try {
      final connectivity = await _connectivityChecker();
      if (!_isOnlineResults(connectivity)) {
        await _reloadItems();
        return ReplaySummary(deferred: pendingCount);
      }

      final db = await _databaseProvider();
      final rows = await db.query(
        table,
        where: 'status = ?',
        whereArgs: [OfflineActionStatus.pending.name],
        orderBy: 'created_at ASC, id ASC',
      );

      for (var i = 0; i < rows.length; i++) {
        final item = OfflineActionItem.fromRow(rows[i]);
        final attemptMs = _clock().millisecondsSinceEpoch;

        try {
          await _dispatchItem(item);
          await db.delete(table, where: 'id = ?', whereArgs: [item.id]);
          succeeded++;
        } on ApiAuthException {
          // Auth refresh failed; stop replay and preserve remaining pending
          // actions with their original idempotency keys.
          deferred = rows.length - i;
          break;
        } on ApiException catch (e) {
          if (_isConflictStatus(e.statusCode)) {
            final msg = _formatConflictMessage(e);
            await db.update(
              table,
              {
                'status': OfflineActionStatus.conflict.name,
                'conflict_message': msg,
                'retry_count': item.retryCount + 1,
                'last_attempt_at': attemptMs,
              },
              where: 'id = ?',
              whereArgs: [item.id],
            );
            conflicts++;
          } else {
            // Transient server/rate-limit error: increment retry count, keep
            // the same idempotencyKey, and stop to preserve FIFO ordering.
            await db.update(
              table,
              {
                'retry_count': item.retryCount + 1,
                'last_attempt_at': attemptMs,
              },
              where: 'id = ?',
              whereArgs: [item.id],
            );
            deferred = rows.length - i;
            break;
          }
        } catch (_) {
          // Network/timeout error: preserve FIFO order by halting this pass.
          await db.update(
            table,
            {
              'retry_count': item.retryCount + 1,
              'last_attempt_at': attemptMs,
            },
            where: 'id = ?',
            whereArgs: [item.id],
          );
          deferred = rows.length - i;
          break;
        }
      }

      await _reloadItems();
    } finally {
      _isReplaying = false;
      notifyListeners();
    }

    if (_replayQueued) {
      _replayQueued = false;
      final followUp = await replayPending();
      return ReplaySummary(
        succeeded: succeeded + followUp.succeeded,
        conflicts: conflicts + followUp.conflicts,
        deferred: followUp.deferred,
      );
    }

    return ReplaySummary(
      succeeded: succeeded,
      conflicts: conflicts,
      deferred: deferred,
    );
  }

  Future<void> _dispatchItem(OfflineActionItem item) async {
    switch (item.method) {
      case 'PUT':
        await _apiClient.put(
          item.endpoint,
          body: item.payload,
          idempotencyKey: item.idempotencyKey,
        );
      case 'PATCH':
        await _apiClient.patch(
          item.endpoint,
          body: item.payload,
          idempotencyKey: item.idempotencyKey,
        );
      case 'POST':
      default:
        await _apiClient.post(
          item.endpoint,
          body: item.payload,
          idempotencyKey: item.idempotencyKey,
        );
    }
  }

  static bool _isConflictStatus(int statusCode) {
    return statusCode == 404 ||
        statusCode == 409 ||
        statusCode == 410 ||
        statusCode == 422;
  }

  static String _formatConflictMessage(ApiException e) {
    String? serverDetail;
    final rawBody = e.body;
    if (rawBody != null && rawBody.isNotEmpty) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map<String, dynamic>) {
          serverDetail =
              (decoded['message'] ?? decoded['error'])?.toString().trim();
        }
      } catch (_) {
        serverDetail = rawBody.trim();
      }
    }

    final detail = (serverDetail != null && serverDetail.isNotEmpty)
        ? serverDetail
        : e.message;

    if (e.statusCode == 409 || e.statusCode == 410) {
      return 'Action conflicted with server state while offline: $detail';
    }
    if (e.statusCode == 404) {
      return 'Target trip or resource was no longer found: $detail';
    }
    return 'Action could not be applied ($detail)';
  }

  /// Re-queues a conflicted item back to `'pending'` using its original
  /// idempotency key and triggers a replay pass.
  Future<void> retryConflict(int id) async {
    final db = await _databaseProvider();
    await db.update(
      table,
      {
        'status': OfflineActionStatus.pending.name,
        'conflict_message': null,
      },
      where: 'id = ?',
      whereArgs: [id],
    );
    await _reloadItems();
    await replayPending();
  }

  /// Removes an item from the queue (e.g., after acknowledging a conflict).
  Future<void> dismissItem(int id) async {
    final db = await _databaseProvider();
    await db.delete(table, where: 'id = ?', whereArgs: [id]);
    await _reloadItems();
  }

  /// Clears all queued items.
  Future<void> clearAll() async {
    final db = await _databaseProvider();
    await db.delete(table);
    await _reloadItems();
  }

  Future<void> _reloadItems() async {
    final db = await _databaseProvider();
    final rows = await db.query(table, orderBy: 'created_at ASC, id ASC');
    _items = rows.map(OfflineActionItem.fromRow).toList(growable: false);
    notifyListeners();
  }

  @override
  void dispose() {
    _connectivitySub?.cancel();
    if (_apiClientOverride == null) {
      _lazyApiClient?.close();
    }
    super.dispose();
  }
}
