import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:truxify_driver/screens/data_privacy_screen.dart';
import 'package:truxify_driver/services/api_client.dart';

class MockApiClient extends Mock implements ApiClient {}

void main() {
  late MockApiClient mockApiClient;

  setUp(() {
    mockApiClient = MockApiClient();

    when(() => mockApiClient.get('/api/privacy/retention-policy')).thenAnswer(
      (_) async => {
        'retentionPolicy': {
          'telemetryRetentionDays': 30,
          'documentsRetentionDays': 365,
          'logsRetentionDays': 90,
          'accountDeletionGraceDays': 30,
        },
        'retainedRecordsNotice': [
          {
            'category': 'invoices_and_tax_records',
            'reason': 'Required for GST compliance.',
          },
        ],
      },
    );

    when(() => mockApiClient.get('/api/privacy/export')).thenAnswer(
      (_) async => {
        'subjectId': 'user-1',
        'data': {
          'profile': {'id': 'user-1', 'full_name': 'Driver One'},
          'orders': [],
        },
      },
    );

    when(
      () => mockApiClient.post(
        '/api/privacy/deletion-request',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer(
      (_) async => {
        'request': {
          'status': 'pending',
          'scheduled_purge_at': '2027-01-01T00:00:00.000Z',
        },
      },
    );
  });

  testWidgets('displays retention limits, retained notice, and exports JSON',
      (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: DataPrivacyScreen(apiClient: mockApiClient),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Data Retention Limits'), findsOneWidget);
    expect(find.textContaining('30 days'), findsWidgets);
    expect(find.text('Records Retained After Deletion'), findsOneWidget);
    expect(find.textContaining('invoices_and_tax_records'), findsOneWidget);

    await tester.tap(find.text('Export My Data (JSON)'));
    await tester.pumpAndSettle();

    expect(find.text('Exported JSON'), findsOneWidget);
    expect(find.textContaining('"subjectId": "user-1"'), findsOneWidget);
  });
}
