import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:truxify_driver/services/api_client.dart';
import 'package:truxify_driver/services/route_poi_service.dart';
import 'package:truxify_driver/widgets/route_poi_sheet.dart';

class MockApiClient extends Mock implements ApiClient {}

void main() {
  test('RoutePoiService caches per route segment across minor GPS updates',
      () async {
    final mockApi = MockApiClient();
    when(
      () => mockApi.post(
        '/api/routes/pois',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer(
      (_) async => {
        'success': true,
        'cached': false,
        'pois': [
          {
            'id': 'node:1',
            'name': 'NH48 Fuel Stop',
            'type': 'fuel',
            'lat': 19.3,
            'lng': 73.06,
            'distanceKm': 0.8,
            'navigationUrl': 'https://www.google.com/maps/dir/?api=1&destination=19.3,73.06',
          },
        ],
      },
    );

    final service = RoutePoiService(apiClient: mockApi);
    final p1 = await service.fetchPoisAlongRoute(
      waypoints: const [RouteWaypoint(lat: 19.2961, lng: 73.0611)],
    );
    final p2 = await service.fetchPoisAlongRoute(
      waypoints: const [RouteWaypoint(lat: 19.2988, lng: 73.0642)],
    );

    expect(p1.length, 1);
    expect(p2.length, 1);
    verify(
      () => mockApi.post(
        '/api/routes/pois',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).called(1);
  });

  testWidgets('RoutePoiSheet filters by category and shows helpful empty message',
      (tester) async {
    final mockApi = MockApiClient();
    when(
      () => mockApi.post(
        '/api/routes/pois',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer(
      (_) async => {
        'success': true,
        'pois': [
          {
            'id': 'node:1',
            'name': 'NH48 Fuel Stop',
            'type': 'fuel',
            'lat': 19.3,
            'lng': 73.06,
            'distanceKm': 0.8,
            'navigationUrl': 'https://www.google.com/maps/dir/?api=1&destination=19.3,73.06',
          },
          {
            'id': 'node:2',
            'name': 'Highway Dhaba',
            'type': 'food',
            'lat': 19.25,
            'lng': 73.12,
            'distanceKm': 1.5,
            'navigationUrl': 'https://www.google.com/maps/dir/?api=1&destination=19.25,73.12',
          },
        ],
      },
    );

    final service = RoutePoiService(apiClient: mockApi);
    RoutePoi? navigatedTo;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RoutePoiSheet(
            waypoints: const [RouteWaypoint(lat: 19.29, lng: 73.06)],
            service: service,
            onNavigate: (poi) async => navigatedTo = poi,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('NH48 Fuel Stop'), findsOneWidget);
    expect(find.text('Highway Dhaba'), findsOneWidget);

    await tester.tap(find.text('Fuel'));
    await tester.pumpAndSettle();
    expect(find.text('NH48 Fuel Stop'), findsOneWidget);
    expect(find.text('Highway Dhaba'), findsNothing);

    await tester.tap(find.text('Navigate'));
    await tester.pumpAndSettle();
    expect(navigatedTo?.name, 'NH48 Fuel Stop');

    await tester.tap(find.text('Mechanic'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('No mechanic stops found near this route segment'),
      findsOneWidget,
    );
  });
}
