import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:truxify_customer/models/saved_address.dart';
import 'package:truxify_customer/models/shipment_template.dart';
import 'package:truxify_customer/repositories/address_repository.dart';
import 'package:truxify_customer/repositories/shipment_template_repository.dart';
import 'package:truxify_customer/screens/find_trucks_screen.dart';
import 'package:truxify_customer/screens/shipment_templates_screen.dart';

class MockAddressRepository extends Mock implements AddressRepository {}

class MockShipmentTemplateRepository extends Mock
    implements ShipmentTemplateRepository {}

void main() {
  test('SavedAddress preserves contactName, contactPhone, and landmarkNotes', () {
    final addr = SavedAddress.fromMap({
      'id': 'addr-1',
      'user_id': 'user-1',
      'label': 'Warehouse',
      'address_line': 'Plot 12, MIDC',
      'city': 'Pune',
      'state': 'Maharashtra',
      'pincode': '411019',
      'contact_name': 'Ramesh',
      'contact_phone': '9876543210',
      'landmark_notes': 'Near Gate 2',
      'is_default': true,
    });

    expect(addr.contactName, 'Ramesh');
    expect(addr.contactPhone, '9876543210');
    expect(addr.landmarkNotes, 'Near Gate 2');
    expect(addr.toMap()['contact_name'], 'Ramesh');
  });

  testWidgets('FindTrucksScreen prefills every field from initialTemplate',
      (tester) async {
    final mockRepo = MockAddressRepository();
    when(() => mockRepo.fetchAll()).thenAnswer((_) async => <SavedAddress>[]);

    const template = ShipmentTemplate(
      id: 'tmpl-1',
      userId: 'user-1',
      name: 'Pune Auto Parts',
      goodsType: 'Machinery',
      weightKg: 3500,
      lengthCm: 240,
      widthCm: 140,
      heightCm: 110,
      pickupAddress: 'Bhiwandi Hub, Thane',
      dropAddress: 'Chakan Phase 2, Pune',
      stacked: false,
      fragile: true,
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: FindTrucksScreen(
            addressRepository: mockRepo,
            initialTemplate: template,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Bhiwandi Hub, Thane'), findsOneWidget);
    expect(find.text('Chakan Phase 2, Pune'), findsOneWidget);
    expect(find.text('3.5'), findsOneWidget);
    expect(find.text('240.0'), findsOneWidget);
    expect(find.text('140.0'), findsOneWidget);
    expect(find.text('110.0'), findsOneWidget);
  });

  testWidgets('ShipmentTemplatesScreen starts booking in one tap',
      (tester) async {
    final mockTemplateRepo = MockShipmentTemplateRepository();
    const template = ShipmentTemplate(
      id: 'tmpl-1',
      userId: 'user-1',
      name: 'Daily Textiles',
      goodsType: 'Textile',
      weightKg: 2000,
      lengthCm: 200,
      widthCm: 120,
      heightCm: 100,
      pickupAddress: 'Surat Textile Park',
      dropAddress: 'Bhiwandi Hub',
    );

    when(() => mockTemplateRepo.fetchAll())
        .thenAnswer((_) async => [template]);

    ShipmentTemplate? booked;
    await tester.pumpWidget(
      MaterialApp(
        home: ShipmentTemplatesScreen(
          repository: mockTemplateRepo,
          onStartBooking: (t) => booked = t,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Start Booking'));
    await tester.pumpAndSettle();

    expect(booked?.id, 'tmpl-1');
  });
}
