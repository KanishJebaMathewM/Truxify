import 'package:flutter/material.dart';

import '../models/shipment_template.dart';
import '../repositories/shipment_template_repository.dart';
import '../theme/app_theme.dart';
import '../widgets/common_widgets.dart';
import 'find_trucks_screen.dart';

class ShipmentTemplatesScreen extends StatefulWidget {
  const ShipmentTemplatesScreen({
    super.key,
    this.repository,
    this.onStartBooking,
  });

  final ShipmentTemplateRepository? repository;
  final void Function(ShipmentTemplate template)? onStartBooking;

  @override
  State<ShipmentTemplatesScreen> createState() =>
      _ShipmentTemplatesScreenState();
}

class _ShipmentTemplatesScreenState extends State<ShipmentTemplatesScreen> {
  late final ShipmentTemplateRepository _repo;
  List<ShipmentTemplate> _templates = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _repo = widget.repository ?? ShipmentTemplateRepository();
    _load();
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final items = await _repo.fetchAll();
      if (mounted) setState(() => _templates = items);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _showError(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(msg), backgroundColor: Colors.red.shade600),
    );
  }

  Future<void> _openEditor({ShipmentTemplate? existing}) async {
    if (existing == null &&
        _templates.length >= ShipmentTemplateRepository.maxTemplates) {
      _showError(
        'Maximum limit of ${ShipmentTemplateRepository.maxTemplates} '
        'shipment templates reached.',
      );
      return;
    }

    final result = await showModalBottomSheet<ShipmentTemplate>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _TemplateEditorSheet(existing: existing),
    );
    if (result == null) return;

    try {
      if (existing == null) {
        await _repo.create(result);
      } else {
        await _repo.update(result);
      }
      await _load();
    } catch (e) {
      _showError('Failed to save template: $e');
    }
  }

  Future<void> _deleteTemplate(ShipmentTemplate template) async {
    try {
      await _repo.delete(template.id);
      await _load();
    } catch (e) {
      _showError('Failed to delete template: $e');
    }
  }

  void _bookFromTemplate(ShipmentTemplate template) {
    if (widget.onStartBooking != null) {
      widget.onStartBooking!(template);
      return;
    }
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => FindTrucksScreen(initialTemplate: template),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Shipment Templates'),
        actions: [
          IconButton(
            onPressed: () => _openEditor(),
            icon: const Icon(Icons.add_rounded),
            tooltip: 'New Template',
          ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(_error!),
                      const SizedBox(height: 12),
                      OutlinedButton(
                        onPressed: _load,
                        child: const Text('Retry'),
                      ),
                    ],
                  ),
                )
              : _templates.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.inventory_2_outlined, size: 56),
                            const SizedBox(height: 12),
                            const Text('No shipment templates yet'),
                            const SizedBox(height: 16),
                            PrimaryButton(
                              label: 'Create Template',
                              onPressed: () => _openEditor(),
                            ),
                          ],
                        ),
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.all(16),
                      itemCount: _templates.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 12),
                      itemBuilder: (context, index) {
                        final t = _templates[index];
                        return Card(
                          child: Padding(
                            padding: const EdgeInsets.all(14),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Expanded(
                                      child: Text(
                                        t.name,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w700,
                                          fontSize: 16,
                                        ),
                                      ),
                                    ),
                                    IconButton(
                                      tooltip: 'Edit',
                                      icon: const Icon(Icons.edit_outlined),
                                      onPressed: () => _openEditor(existing: t),
                                    ),
                                    IconButton(
                                      tooltip: 'Delete',
                                      icon: Icon(
                                        Icons.delete_outline_rounded,
                                        color: Colors.red.shade400,
                                      ),
                                      onPressed: () => _deleteTemplate(t),
                                    ),
                                  ],
                                ),
                                Text(
                                  '${t.pickupAddress} → ${t.dropAddress}',
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  '${t.goodsType} · ${t.weightKg} kg · '
                                  '${t.lengthCm}×${t.widthCm}×${t.heightCm} cm',
                                  style: Theme.of(context).textTheme.bodySmall,
                                ),
                                const SizedBox(height: 10),
                                SizedBox(
                                  width: double.infinity,
                                  child: FilledButton.icon(
                                    onPressed: () => _bookFromTemplate(t),
                                    icon: const Icon(Icons.flash_on_rounded),
                                    label: const Text('Start Booking'),
                                  ),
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

class _TemplateEditorSheet extends StatefulWidget {
  const _TemplateEditorSheet({this.existing});

  final ShipmentTemplate? existing;

  @override
  State<_TemplateEditorSheet> createState() => _TemplateEditorSheetState();
}

class _TemplateEditorSheetState extends State<_TemplateEditorSheet> {
  final _formKey = GlobalKey<FormState>();
  final _nameCtrl = TextEditingController();
  final _goodsCtrl = TextEditingController(text: 'Textile');
  final _weightCtrl = TextEditingController();
  final _lengthCtrl = TextEditingController();
  final _widthCtrl = TextEditingController();
  final _heightCtrl = TextEditingController();
  final _pickupCtrl = TextEditingController();
  final _dropCtrl = TextEditingController();
  bool _stacked = true;
  bool _fragile = false;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    if (e != null) {
      _nameCtrl.text = e.name;
      _goodsCtrl.text = e.goodsType;
      _weightCtrl.text = e.weightKg.toString();
      _lengthCtrl.text = e.lengthCm.toString();
      _widthCtrl.text = e.widthCm.toString();
      _heightCtrl.text = e.heightCm.toString();
      _pickupCtrl.text = e.pickupAddress;
      _dropCtrl.text = e.dropAddress;
      _stacked = e.stacked;
      _fragile = e.fragile;
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _goodsCtrl.dispose();
    _weightCtrl.dispose();
    _lengthCtrl.dispose();
    _widthCtrl.dispose();
    _heightCtrl.dispose();
    _pickupCtrl.dispose();
    _dropCtrl.dispose();
    super.dispose();
  }

  String? _positiveValidator(String? v) {
    final parsed = double.tryParse((v ?? '').trim());
    if (parsed == null || parsed <= 0) return 'Enter a positive number';
    return null;
  }

  void _submit() {
    if (!_formKey.currentState!.validate()) return;
    final e = widget.existing;
    Navigator.of(context).pop(
      ShipmentTemplate(
        id: e?.id ?? '',
        userId: e?.userId ?? '',
        name: _nameCtrl.text.trim(),
        goodsType: _goodsCtrl.text.trim(),
        weightKg: double.parse(_weightCtrl.text.trim()),
        lengthCm: double.parse(_lengthCtrl.text.trim()),
        widthCm: double.parse(_widthCtrl.text.trim()),
        heightCm: double.parse(_heightCtrl.text.trim()),
        pickupAddress: _pickupCtrl.text.trim(),
        dropAddress: _dropCtrl.text.trim(),
        stacked: _stacked,
        fragile: _fragile,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Container(
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
      ),
      padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + bottom),
      child: SingleChildScrollView(
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                widget.existing == null
                    ? 'New Shipment Template'
                    : 'Edit Shipment Template',
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _nameCtrl,
                decoration: const InputDecoration(labelText: 'Template Name'),
                validator: (v) =>
                    (v == null || v.trim().length < 2) ? 'Required' : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _pickupCtrl,
                decoration: const InputDecoration(labelText: 'Pickup Address'),
                validator: (v) =>
                    (v == null || v.trim().length < 5) ? 'Min 5 chars' : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _dropCtrl,
                decoration: const InputDecoration(labelText: 'Drop Address'),
                validator: (v) =>
                    (v == null || v.trim().length < 5) ? 'Min 5 chars' : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _goodsCtrl,
                decoration: const InputDecoration(labelText: 'Goods Type'),
                validator: (v) =>
                    (v == null || v.trim().isEmpty) ? 'Required' : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _weightCtrl,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Weight (kg)'),
                validator: _positiveValidator,
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextFormField(
                      controller: _lengthCtrl,
                      keyboardType: TextInputType.number,
                      decoration: const InputDecoration(labelText: 'L (cm)'),
                      validator: _positiveValidator,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextFormField(
                      controller: _widthCtrl,
                      keyboardType: TextInputType.number,
                      decoration: const InputDecoration(labelText: 'W (cm)'),
                      validator: _positiveValidator,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextFormField(
                      controller: _heightCtrl,
                      keyboardType: TextInputType.number,
                      decoration: const InputDecoration(labelText: 'H (cm)'),
                      validator: _positiveValidator,
                    ),
                  ),
                ],
              ),
              SwitchListTile.adaptive(
                value: _stacked,
                onChanged: (v) => setState(() => _stacked = v),
                title: const Text('Stackable cargo'),
                contentPadding: EdgeInsets.zero,
                activeThumbColor: TruxifyColors.accent,
              ),
              SwitchListTile.adaptive(
                value: _fragile,
                onChanged: (v) => setState(() => _fragile = v),
                title: const Text('Fragile cargo'),
                contentPadding: EdgeInsets.zero,
                activeThumbColor: TruxifyColors.accent,
              ),
              const SizedBox(height: 12),
              PrimaryButton(label: 'Save Template', onPressed: _submit),
            ],
          ),
        ),
      ),
    );
  }
}
