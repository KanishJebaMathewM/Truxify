import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mocktail/mocktail.dart';
import 'package:truxify_driver/services/api_client.dart';
import 'package:truxify_driver/services/dropoff_photo_service.dart';
import 'package:truxify_driver/services/image_compression_service.dart';

class MockApiClient extends Mock implements ApiClient {}

class MockHttpClient extends Mock implements http.Client {}

void main() {
  setUpAll(() {
    registerFallbackValue(Uri.parse('https://example.com'));
  });

  test('retries slow/transient signed URL upload and succeeds with device SHA-256',
      () async {
    final mockApi = MockApiClient();
    final mockHttp = MockHttpClient();

    final bytes = Uint8List.fromList([1, 2, 3, 4, 5]);
    final hash = ImageCompressionService.computeSha256Hex(bytes);

    when(
      () => mockApi.post(
        '/api/orders/ord-1/dropoff-photos/signed-upload',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer(
      (_) async => {
        'uploadUrl': 'https://storage.example.com/signed-put',
        'storagePath': 'dropoff/ord-1/p1.jpg',
      },
    );

    var putCalls = 0;
    when(
      () => mockHttp.put(
        any(),
        headers: any(named: 'headers'),
        body: any(named: 'body'),
      ),
    ).thenAnswer((_) async {
      putCalls++;
      if (putCalls == 1) {
        return http.Response('Gateway Timeout', 504);
      }
      return http.Response('', 200);
    });

    when(
      () => mockApi.post(
        '/api/orders/ord-1/dropoff-photos/verify',
        body: any(named: 'body'),
        headers: any(named: 'headers'),
        idempotencyKey: any(named: 'idempotencyKey'),
      ),
    ).thenAnswer(
      (_) async => {
        'combinedHash': hash,
        'photo': {'id': 'p1', 'sha256_hash': hash},
      },
    );

    final service = DropoffPhotoService(
      apiClient: mockApi,
      httpClient: mockHttp,
      baseRetryDelay: Duration.zero,
    );

    final statuses = <String>[];
    final result = await service.uploadDropoffPhotos(
      orderId: 'ord-1',
      photos: [
        DropoffPhotoDraft(
          bytes: bytes,
          sha256Hash: hash,
          capturedAt: DateTime.utc(2026, 12, 3, 10),
          capturedLat: 19.076,
          capturedLng: 72.877,
        ),
      ],
      onStatus: statuses.add,
    );

    expect(putCalls, 2);
    expect(result.length, 1);
    expect(
      statuses.any((s) => s.contains('retrying (2/3)')),
      isTrue,
    );
  });

  test('enforces 1-3 photo count and 2 MB size limit', () async {
    final service = DropoffPhotoService(
      apiClient: MockApiClient(),
      httpClient: MockHttpClient(),
      baseRetryDelay: Duration.zero,
    );

    await expectLater(
      service.uploadDropoffPhotos(orderId: 'ord-1', photos: const []),
      throwsArgumentError,
    );

    final oversized = Uint8List(ImageCompressionService.maxPhotoBytes + 1);
    await expectLater(
      service.uploadDropoffPhotos(
        orderId: 'ord-1',
        photos: [
          DropoffPhotoDraft(
            bytes: oversized,
            sha256Hash: 'a' * 64,
            capturedAt: DateTime.utc(2026, 12, 3),
            capturedLat: 19.0,
            capturedLng: 73.0,
          ),
        ],
      ),
      throwsA(isA<ImageSizeLimitException>()),
    );
  });
}
