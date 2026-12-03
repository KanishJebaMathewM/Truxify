import 'dart:io';

import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';

import '../services/dropoff_photo_service.dart';
import '../services/image_compression_service.dart';

/// Captures 1-3 compressed drop-off photos with timestamp and GPS location,
/// computes SHA-256 on device, and uploads via signed URLs with retry.
class DropoffPhotoCaptureScreen extends StatefulWidget {
  const DropoffPhotoCaptureScreen({
    super.key,
    required this.orderId,
    this.photoService,
  });

  final String orderId;
  final DropoffPhotoService? photoService;

  @override
  State<DropoffPhotoCaptureScreen> createState() =>
      _DropoffPhotoCaptureScreenState();
}

class _DropoffPhotoCaptureScreenState extends State<DropoffPhotoCaptureScreen> {
  final ImagePicker _picker = ImagePicker();
  late final DropoffPhotoService _photoService;
  final List<DropoffPhotoDraft> _photos = [];
  bool _uploading = false;
  String _statusText = '';

  @override
  void initState() {
    super.initState();
    _photoService = widget.photoService ?? DropoffPhotoService();
  }

  Future<void> _capturePhoto() async {
    if (_photos.length >= DropoffPhotoService.maxPhotos) return;

    final XFile? picked = await _picker.pickImage(source: ImageSource.camera);
    if (picked == null) return;

    try {
      final rawFile = File(picked.path);
      final compressed =
          await ImageCompressionService.compressImage(rawFile) ?? rawFile;
      final bytes = await compressed.readAsBytes();
      final hash = ImageCompressionService.computeSha256Hex(bytes);
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.high),
      );

      if (!mounted) return;
      setState(() {
        _photos.add(
          DropoffPhotoDraft(
            bytes: bytes,
            sha256Hash: hash,
            capturedAt: DateTime.now().toUtc(),
            capturedLat: pos.latitude,
            capturedLng: pos.longitude,
          ),
        );
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not prepare photo: $e')),
      );
    }
  }

  Future<void> _submit() async {
    if (_photos.isEmpty) return;
    setState(() {
      _uploading = true;
      _statusText = 'Starting upload...';
    });
    try {
      await _photoService.uploadDropoffPhotos(
        orderId: widget.orderId,
        photos: _photos,
        onStatus: (status) {
          if (mounted) setState(() => _statusText = status);
        },
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Drop-off photos verified and saved.')),
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _statusText = 'Upload failed: $e');
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Upload failed (tap Upload to retry): $e')),
      );
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Drop-Off Proof Photos')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Capture 1 to ${DropoffPhotoService.maxPhotos} photos at drop-off. '
              'Images are compressed, metadata-stripped, and SHA-256 verified.',
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              onPressed:
                  _uploading || _photos.length >= DropoffPhotoService.maxPhotos
                      ? null
                      : _capturePhoto,
              icon: const Icon(Icons.camera_alt_rounded),
              label: Text(
                'Capture Photo (${_photos.length}/${DropoffPhotoService.maxPhotos})',
              ),
            ),
            const SizedBox(height: 12),
            Expanded(
              child: ListView.builder(
                itemCount: _photos.length,
                itemBuilder: (_, index) {
                  final p = _photos[index];
                  return Card(
                    child: ListTile(
                      leading: Image.memory(
                        p.bytes,
                        width: 48,
                        height: 48,
                        fit: BoxFit.cover,
                      ),
                      title: Text('Photo ${index + 1} (${(p.bytes.length / 1024).toStringAsFixed(0)} KB)'),
                      subtitle: Text(
                        '${p.capturedAt.toIso8601String()}\n'
                        'GPS: ${p.capturedLat.toStringAsFixed(4)}, ${p.capturedLng.toStringAsFixed(4)}\n'
                        'SHA-256: ${p.sha256Hash.substring(0, 12)}...',
                      ),
                      trailing: _uploading
                          ? null
                          : IconButton(
                              icon: const Icon(Icons.delete_outline_rounded),
                              onPressed: () =>
                                  setState(() => _photos.removeAt(index)),
                            ),
                    ),
                  );
                },
              ),
            ),
            if (_statusText.isNotEmpty) ...[
              Text(_statusText, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 8),
            ],
            FilledButton(
              onPressed: _uploading || _photos.isEmpty ? null : _submit,
              child: Text(_uploading ? 'Uploading...' : 'Upload & Verify Photos'),
            ),
          ],
        ),
      ),
    );
  }
}
