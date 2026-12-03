import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/route_poi_service.dart';

/// Bottom sheet displaying cached OpenStreetMap points of interest along the
/// driver's planned route with filters for Fuel, Food, Rest, and Mechanic.
class RoutePoiSheet extends StatefulWidget {
  const RoutePoiSheet({
    super.key,
    required this.waypoints,
    this.service,
    this.onNavigate,
  });

  final List<RouteWaypoint> waypoints;
  final RoutePoiService? service;
  final Future<void> Function(RoutePoi poi)? onNavigate;

  @override
  State<RoutePoiSheet> createState() => _RoutePoiSheetState();
}

class _RoutePoiSheetState extends State<RoutePoiSheet> {
  late final RoutePoiService _service;
  RoutePoiType? _selectedType; // null == All
  List<RoutePoi> _allPois = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _service = widget.service ?? RoutePoiService();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final pois = await _service.fetchPoisAlongRoute(
        waypoints: widget.waypoints,
      );
      if (!mounted) return;
      setState(() => _allPois = pois);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Could not load nearby route stops: $e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  List<RoutePoi> get _filteredPois {
    if (_selectedType == null) return _allPois;
    return _allPois
        .where((p) => p.type == _selectedType)
        .toList(growable: false);
  }

  Future<void> _openNavigation(RoutePoi poi) async {
    if (widget.onNavigate != null) {
      await widget.onNavigate!(poi);
      return;
    }
    final uri = Uri.parse(poi.navigationUrl);
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final filtered = _filteredPois;

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Stops Along Route',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 10),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  FilterChip(
                    label: const Text('All'),
                    selected: _selectedType == null,
                    onSelected: (_) => setState(() => _selectedType = null),
                  ),
                  const SizedBox(width: 8),
                  for (final type in RoutePoiType.values) ...[
                    FilterChip(
                      label: Text(type.label),
                      selected: _selectedType == type,
                      onSelected: (_) => setState(() => _selectedType = type),
                    ),
                    const SizedBox(width: 8),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 12),
            if (_loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 32),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_error != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 20),
                child: Column(
                  children: [
                    Text(_error!),
                    const SizedBox(height: 10),
                    OutlinedButton(
                      onPressed: _load,
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              )
            else if (filtered.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 28),
                child: Center(
                  child: Text(
                    _selectedType == null
                        ? 'No fuel, food, rest, or mechanic stops found near this route segment.'
                        : 'No ${_selectedType!.label.toLowerCase()} stops found near this route segment. Try another filter.',
                    textAlign: TextAlign.center,
                  ),
                ),
              )
            else
              ConstrainedBox(
                constraints: BoxConstraints(
                  maxHeight: MediaQuery.of(context).size.height * 0.5,
                ),
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: filtered.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (_, index) {
                    final poi = filtered[index];
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(_iconFor(poi.type)),
                      title: Text(poi.name),
                      subtitle: Text(
                        '${poi.type.label} · ${poi.distanceKm.toStringAsFixed(1)} km from route',
                      ),
                      trailing: TextButton.icon(
                        onPressed: () => _openNavigation(poi),
                        icon: const Icon(Icons.directions_rounded, size: 18),
                        label: const Text('Navigate'),
                      ),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  static IconData _iconFor(RoutePoiType type) {
    switch (type) {
      case RoutePoiType.fuel:
        return Icons.local_gas_station_rounded;
      case RoutePoiType.food:
        return Icons.restaurant_rounded;
      case RoutePoiType.rest:
        return Icons.hotel_rounded;
      case RoutePoiType.mechanic:
        return Icons.build_rounded;
    }
  }
}
