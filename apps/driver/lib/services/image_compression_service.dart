import 'dart:io';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:path_provider/path_provider.dart';

class ImageSizeLimitException implements Exception {
  const ImageSizeLimitException(this.message);
  final String message;

  @override
  String toString() => 'ImageSizeLimitException: $message';
}

class ImageCompressionService {
  static const int maxPhotoBytes = 2 * 1024 * 1024; // 2 MB

  /// Computes lowercase hex SHA-256 digest for [bytes].
  static String computeSha256Hex(List<int> bytes) {
    return sha256.convert(bytes).toString();
  }

  /// Compresses [file], strips unneeded EXIF metadata (`keepExif: false`),
  /// and enforces [maxBytes] (default 2 MB).
  static Future<File?> compressImage(
    File file, {
    int maxBytes = maxPhotoBytes,
  }) async {
    try {
      final dir = await getTemporaryDirectory();
      File? best;

      for (final quality in const [80, 60, 45]) {
        final targetPath =
            '${dir.absolute.path}/temp_${DateTime.now().millisecondsSinceEpoch}_q$quality.jpg';

        final XFile? compressedFile =
            await FlutterImageCompress.compressAndGetFile(
          file.absolute.path,
          targetPath,
          quality: quality,
          minWidth: 1600,
          minHeight: 1600,
          keepExif: false, // Strip unneeded metadata
        );

        if (compressedFile != null) {
          final candidate = File(compressedFile.path);
          best = candidate;
          if (await candidate.length() <= maxBytes) {
            return candidate;
          }
        }
      }

      if (best != null && await best.length() > maxBytes) {
        throw ImageSizeLimitException(
          'Compressed image still exceeds ${(maxBytes / (1024 * 1024)).toStringAsFixed(1)} MB limit',
        );
      }
      if (best != null) return best;
    } on ImageSizeLimitException {
      rethrow;
    } catch (e) {
      debugPrint('Compression error: $e');
    }

    if (await file.length() > maxBytes) {
      throw ImageSizeLimitException(
        'Image exceeds ${(maxBytes / (1024 * 1024)).toStringAsFixed(1)} MB limit',
      );
    }
    return file;
  }

  static String getFileSize(File file) {
    final bytes = file.lengthSync();
    if (bytes <= 0) return '0 B';
    final kb = bytes / 1024;
    if (kb > 1024) {
      return '${(kb / 1024).toStringAsFixed(2)} MB';
    }
    return '${kb.toStringAsFixed(0)} KB';
  }
}
