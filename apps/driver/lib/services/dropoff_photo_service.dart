import 'dart:async';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'api_client.dart';
import 'image_compression_service.dart';

class DropoffPhotoDraft {
  const DropoffPhotoDraft({
    required this.bytes,
    required this.sha256Hash,
    required this.capturedAt,
    required this.capturedLat,
    required this.capturedLng,
    this.mimeType = 'image/jpeg',
  });

  final Uint8List bytes;
  final String sha256Hash;
  final DateTime capturedAt;
  final double capturedLat;
  final double capturedLng;
  final String mimeType;
}

typedef UploadStatusCallback = void Function(String status);

/// Uploads 1-3 compressed drop-off photos via signed URLs with device-computed
/// SHA-256 verification and exponential-backoff retries for slow connections.
class DropoffPhotoService {
  DropoffPhotoService({
    ApiClient? apiClient,
    http.Client? httpClient,
    Duration baseRetryDelay = const Duration(seconds: 2),
  })  : _apiClient = apiClient ?? ApiClient(),
        _httpClient = httpClient ?? http.Client(),
        _baseRetryDelay = baseRetryDelay;

  final ApiClient _apiClient;
  final http.Client _httpClient;
  final Duration _baseRetryDelay;

  static const int minPhotos = 1;
  static const int maxPhotos = 3;
  static const int maxUploadAttempts = 3;
  static const Duration uploadTimeout = Duration(seconds: 30);

  Future<List<Map<String, dynamic>>> uploadDropoffPhotos({
    required String orderId,
    required List<DropoffPhotoDraft> photos,
    UploadStatusCallback? onStatus,
  }) async {
    if (photos.length < minPhotos || photos.length > maxPhotos) {
      throw ArgumentError(
        'Between $minPhotos and $maxPhotos drop-off photos are required',
      );
    }

    for (final p in photos) {
      if (p.bytes.isEmpty ||
          p.bytes.length > ImageCompressionService.maxPhotoBytes) {
        throw const ImageSizeLimitException(
          'Photo exceeds 2 MB compressed size limit',
        );
      }
    }

    final verifiedResults = <Map<String, dynamic>>[];

    for (var i = 0; i < photos.length; i++) {
      final photo = photos[i];
      final label = 'Photo ${i + 1} of ${photos.length}';

      onStatus?.call('$label: Requesting signed upload URL...');
      final signed = await _apiClient.post(
        '/api/orders/$orderId/dropoff-photos/signed-upload',
        body: {
          'sha256Hash': photo.sha256Hash,
          'mimeType': photo.mimeType,
          'byteSize': photo.bytes.length,
        },
      );

      final signedMap = signed as Map<String, dynamic>;
      final uploadUrl = signedMap['uploadUrl'] as String;
      final storagePath = signedMap['storagePath'] as String;

      await _putWithRetry(
        uploadUrl: uploadUrl,
        photo: photo,
        label: label,
        onStatus: onStatus,
      );

      onStatus?.call('$label: Verifying SHA-256 hash on server...');
      final verified = await _apiClient.post(
        '/api/orders/$orderId/dropoff-photos/verify',
        body: {
          'storagePath': storagePath,
          'sha256Hash': photo.sha256Hash,
          'mimeType': photo.mimeType,
          'capturedAt': photo.capturedAt.toUtc().toIso8601String(),
          'capturedLat': photo.capturedLat,
          'capturedLng': photo.capturedLng,
        },
      );
      verifiedResults.add(verified as Map<String, dynamic>);
    }

    return verifiedResults;
  }

  Future<void> _putWithRetry({
    required String uploadUrl,
    required DropoffPhotoDraft photo,
    required String label,
    UploadStatusCallback? onStatus,
  }) async {
    Object? lastError;

    for (var attempt = 1; attempt <= maxUploadAttempts; attempt++) {
      try {
        onStatus?.call(
          attempt == 1
              ? '$label: Uploading...'
              : '$label: Slow connection, retrying ($attempt/$maxUploadAttempts)...',
        );

        final response = await _httpClient
            .put(
              Uri.parse(uploadUrl),
              headers: {'Content-Type': photo.mimeType},
              body: photo.bytes,
            )
            .timeout(uploadTimeout);

        if (response.statusCode >= 200 && response.statusCode < 300) {
          return;
        }
        lastError = Exception('Signed upload failed with HTTP ${response.statusCode}');
      } catch (e) {
        lastError = e;
      }

      if (attempt < maxUploadAttempts && _baseRetryDelay > Duration.zero) {
        await Future<void>.delayed(_baseRetryDelay * attempt);
      }
    }

    throw Exception(
      '$label upload failed after $maxUploadAttempts attempts: $lastError',
    );
  }
}
