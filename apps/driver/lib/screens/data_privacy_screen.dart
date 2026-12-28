import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '../services/api_client.dart';
import '../theme/app_theme.dart';

/// Screen for DPDPA data rights: viewing retention periods, exporting user data
/// as JSON, and requesting or cancelling account deletion with a grace period.
class DataPrivacyScreen extends StatefulWidget {
  const DataPrivacyScreen({
    super.key,
    this.apiClient,
  });

  final ApiClient? apiClient;

  @override
  State<DataPrivacyScreen> createState() => _DataPrivacyScreenState();
}

class _DataPrivacyScreenState extends State<DataPrivacyScreen> {
  late final ApiClient _apiClient;
  late final bool _ownsClient;

  bool _loadingPolicy = true;
  bool _exporting = false;
  bool _submittingDeletion = false;
  String? _errorMessage;
  String? _exportedJson;
  Map<String, dynamic>? _retentionPolicy;
  List<Map<String, dynamic>> _retainedCategories = const [];
  Map<String, dynamic>? _deletionRequest;

  @override
  void initState() {
    super.initState();
    _ownsClient = widget.apiClient == null;
    _apiClient = widget.apiClient ?? ApiClient();
    _loadPolicy();
  }

  @override
  void dispose() {
    if (_ownsClient) {
      _apiClient.close();
    }
    super.dispose();
  }

  Future<void> _loadPolicy() async {
    setState(() {
      _loadingPolicy = true;
      _errorMessage = null;
    });
    try {
      final res = await _apiClient.get('/api/privacy/retention-policy');
      if (!mounted) return;
      if (res is Map<String, dynamic>) {
        setState(() {
          _retentionPolicy =
              res['retentionPolicy'] as Map<String, dynamic>? ?? {};
          _retainedCategories =
              (res['retainedRecordsNotice'] as List? ?? const [])
                  .whereType<Map<String, dynamic>>()
                  .toList();
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = 'Could not load retention policy: $e');
    } finally {
      if (mounted) {
        setState(() => _loadingPolicy = false);
      }
    }
  }

  Future<void> _requestDataExport() async {
    setState(() {
      _exporting = true;
      _errorMessage = null;
    });
    try {
      final res = await _apiClient.get('/api/privacy/export');
      if (!mounted) return;
      const encoder = JsonEncoder.withIndent('  ');
      setState(() {
        _exportedJson = encoder.convert(res);
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Personal data export ready (JSON).')),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = 'Data export failed: $e');
    } finally {
      if (mounted) {
        setState(() => _exporting = false);
      }
    }
  }

  Future<void> _requestAccountDeletion() async {
    final graceDays = _retentionPolicy?['accountDeletionGraceDays'] ?? 30;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Request Account Deletion?'),
        content: Text(
          'Your account will be scheduled for anonymization after a '
          '$graceDays-day grace period. You can cancel during this window.\n\n'
          'Invoices, escrow/settlement records, on-chain hashes, and shared '
          'order records needed by counterparties will still be retained as '
          'required by law.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Keep Account'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: TruxifyColors.error),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Schedule Deletion'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    setState(() {
      _submittingDeletion = true;
      _errorMessage = null;
    });
    try {
      final res = await _apiClient.post(
        '/api/privacy/deletion-request',
        body: {'reason': 'User requested deletion from app'},
      );
      if (!mounted) return;
      if (res is Map<String, dynamic>) {
        setState(() {
          _deletionRequest = res['request'] as Map<String, dynamic>?;
        });
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Account deletion scheduled ($graceDays-day grace period).',
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = 'Deletion request failed: $e');
    } finally {
      if (mounted) {
        setState(() => _submittingDeletion = false);
      }
    }
  }

  Future<void> _cancelAccountDeletion() async {
    setState(() {
      _submittingDeletion = true;
      _errorMessage = null;
    });
    try {
      await _apiClient.delete('/api/privacy/deletion-request');
      if (!mounted) return;
      setState(() => _deletionRequest = null);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Account deletion request cancelled.')),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = 'Could not cancel deletion request: $e');
    } finally {
      if (mounted) {
        setState(() => _submittingDeletion = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final telemetryDays = _retentionPolicy?['telemetryRetentionDays'] ?? 30;
    final documentsDays = _retentionPolicy?['documentsRetentionDays'] ?? 365;
    final logsDays = _retentionPolicy?['logsRetentionDays'] ?? 90;
    final graceDays = _retentionPolicy?['accountDeletionGraceDays'] ?? 30;

    return Scaffold(
      appBar: AppBar(
        title: Text(
          'Data & Privacy',
          style: GoogleFonts.dmSans(fontWeight: FontWeight.w700),
        ),
      ),
      body: _loadingPolicy
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (_errorMessage != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEE2E2),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      _errorMessage!,
                      style: const TextStyle(color: Color(0xFF991B1B)),
                    ),
                  ),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Data Retention Limits',
                          style: GoogleFonts.dmSans(
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Text('• GPS Telemetry: $telemetryDays days (then anonymized aggregates only)'),
                        Text('• Uploaded Documents: $documentsDays days (non-statutory)'),
                        Text('• Operational Logs: $logsDays days'),
                        Text('• Account Deletion Grace Period: $graceDays days'),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Records Retained After Deletion',
                          style: GoogleFonts.dmSans(
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 8),
                        if (_retainedCategories.isEmpty)
                          const Text(
                            'Invoices, escrow ledgers, on-chain Polygon hashes, '
                            'and anonymized shared order records are retained '
                            'for statutory and counterparty obligations.',
                          )
                        else
                          for (final item in _retainedCategories)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 6),
                              child: Text(
                                '• ${item['category']}: ${item['reason']}',
                              ),
                            ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                FilledButton.icon(
                  onPressed: _exporting ? null : _requestDataExport,
                  icon: const Icon(Icons.download_rounded),
                  label: Text(
                    _exporting ? 'Preparing Export...' : 'Export My Data (JSON)',
                  ),
                ),
                if (_exportedJson != null) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              const Text(
                                'Exported JSON',
                                style: TextStyle(fontWeight: FontWeight.w700),
                              ),
                              TextButton.icon(
                                onPressed: () {
                                  Clipboard.setData(
                                    ClipboardData(text: _exportedJson!),
                                  );
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(
                                      content: Text('JSON copied to clipboard'),
                                    ),
                                  );
                                },
                                icon: const Icon(Icons.copy_rounded, size: 16),
                                label: const Text('Copy'),
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          SelectableText(
                            _exportedJson!,
                            style: const TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 11,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 20),
                if (_deletionRequest != null) ...[
                  Card(
                    color: const Color(0xFFFEF3C7),
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Account Deletion Scheduled',
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              color: Color(0xFF92400E),
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'Scheduled purge: ${_deletionRequest!['scheduled_purge_at'] ?? ''}',
                            style: const TextStyle(color: Color(0xFF92400E)),
                          ),
                          const SizedBox(height: 10),
                          OutlinedButton(
                            onPressed: _submittingDeletion
                                ? null
                                : _cancelAccountDeletion,
                            child: const Text('Cancel Deletion Request'),
                          ),
                        ],
                      ),
                    ),
                  ),
                ] else
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: TruxifyColors.error,
                    ),
                    onPressed:
                        _submittingDeletion ? null : _requestAccountDeletion,
                    icon: const Icon(Icons.delete_outline_rounded),
                    label: Text(
                      _submittingDeletion
                          ? 'Submitting...'
                          : 'Request Account Deletion',
                    ),
                  ),
              ],
            ),
    );
  }
}
