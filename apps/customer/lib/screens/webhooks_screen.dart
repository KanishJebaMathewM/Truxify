import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../theme/app_theme.dart';
import '../widgets/common_widgets.dart';

class WebhooksScreen extends StatefulWidget {
  const WebhooksScreen({super.key, this.apiClient});

  final ApiClient? apiClient;

  @override
  State<WebhooksScreen> createState() => _WebhooksScreenState();
}

class _WebhooksScreenState extends State<WebhooksScreen> {
  late final ApiClient _apiClient;
  late final bool _ownsClient;

  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _webhooks = const [];

  @override
  void initState() {
    super.initState();
    _ownsClient = widget.apiClient == null;
    _apiClient = widget.apiClient ?? ApiClient();
    _load();
  }

  @override
  void dispose() {
    if (_ownsClient) {
      _apiClient.close();
    }
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await _apiClient.get('/api/webhooks/customer');
      if (!mounted) return;
      final list = (res is Map ? res['webhooks'] as List? : null) ?? const [];
      setState(() {
        _webhooks = list.whereType<Map<String, dynamic>>().toList();
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _registerWebhook() async {
    final urlCtrl = TextEditingController();
    final selectedEvents = <String>{
      'booked',
      'picked_up',
      'in_transit_milestone',
      'delivered',
      'cancelled',
      'dispute_opened',
    };

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Register HTTPS Webhook'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TextField(
                  controller: urlCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Endpoint URL (HTTPS)',
                    hintText: 'https://erp.example.com/webhooks/truxify',
                  ),
                ),
                const SizedBox(height: 12),
                const Text('Events', style: TextStyle(fontWeight: FontWeight.w600)),
                for (final evt in const [
                  'booked',
                  'picked_up',
                  'in_transit_milestone',
                  'delivered',
                  'cancelled',
                  'dispute_opened',
                ])
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: selectedEvents.contains(evt),
                    title: Text(evt),
                    onChanged: (checked) {
                      setDialogState(() {
                        if (checked == true) {
                          selectedEvents.add(evt);
                        } else {
                          selectedEvents.remove(evt);
                        }
                      });
                    },
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: const Text('Register'),
            ),
          ],
        ),
      ),
    );

    if (confirmed != true) return;
    try {
      final res = await _apiClient.post(
        '/api/webhooks/customer',
        body: {
          'url': urlCtrl.text.trim(),
          'events': selectedEvents.toList(),
        },
      );
      await _load();
      if (!mounted) return;
      final secret = res is Map ? res['secret']?.toString() : null;
      if (secret != null && secret.isNotEmpty) {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Webhook Secret (Shown Once)'),
            content: SelectableText(secret),
            actions: [
              TextButton(
                onPressed: () {
                  Clipboard.setData(ClipboardData(text: secret));
                  Navigator.of(ctx).pop();
                },
                child: const Text('Copy & Close'),
              ),
            ],
          ),
        );
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to register webhook: $e')),
      );
    }
  }

  Future<void> _showDeliveryLog(String webhookId) async {
    try {
      final res =
          await _apiClient.get('/api/webhooks/customer/$webhookId/deliveries');
      if (!mounted) return;
      final deliveries =
          ((res is Map ? res['deliveries'] as List? : null) ?? const [])
              .whereType<Map<String, dynamic>>()
              .toList();

      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (_) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Webhook Delivery Log',
                  style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 10),
                if (deliveries.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Center(child: Text('No deliveries recorded yet.')),
                  )
                else
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 360),
                    child: ListView.separated(
                      shrinkWrap: true,
                      itemCount: deliveries.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (_, i) {
                        final d = deliveries[i];
                        return ListTile(
                          dense: true,
                          title: Text('${d['event_type']} · ${d['status']}'),
                          subtitle: Text(
                            'ID: ${d['event_id']}\n'
                            'Attempts: ${d['attempt_count']}/${d['max_attempts']} '
                            '${d['response_status'] != null ? '· HTTP ${d['response_status']}' : ''}',
                          ),
                        );
                      },
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to load deliveries: $e')),
      );
    }
  }

  Future<void> _deleteWebhook(String id) async {
    try {
      await _apiClient.delete('/api/webhooks/customer/$id');
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to delete webhook: $e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Order Webhooks'),
        actions: [
          IconButton(
            onPressed: _registerWebhook,
            icon: const Icon(Icons.add_rounded),
            tooltip: 'Add Webhook',
          ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(child: Text(_error!))
              : _webhooks.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.webhook_rounded, size: 56),
                            const SizedBox(height: 12),
                            const Text('No ERP/warehouse webhooks registered'),
                            const SizedBox(height: 16),
                            PrimaryButton(
                              label: 'Register HTTPS Webhook',
                              onPressed: _registerWebhook,
                            ),
                          ],
                        ),
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.all(16),
                      itemCount: _webhooks.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 12),
                      itemBuilder: (_, i) {
                        final w = _webhooks[i];
                        final id = w['id'].toString();
                        return Card(
                          child: Padding(
                            padding: const EdgeInsets.all(14),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  w['url'].toString(),
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  'Secret: ${w['secret_preview'] ?? 'whsec_••••'}',
                                  style: Theme.of(context).textTheme.bodySmall,
                                ),
                                const SizedBox(height: 8),
                                Row(
                                  children: [
                                    OutlinedButton(
                                      onPressed: () => _showDeliveryLog(id),
                                      child: const Text('Delivery Log'),
                                    ),
                                    const Spacer(),
                                    IconButton(
                                      tooltip: 'Delete',
                                      icon: Icon(
                                        Icons.delete_outline_rounded,
                                        color: TruxifyColors.error,
                                      ),
                                      onPressed: () => _deleteWebhook(id),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
    );
  }
}
