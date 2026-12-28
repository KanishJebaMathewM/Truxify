import 'package:flutter/foundation.dart';

import 'api_client.dart';

enum RoutePoiType {
  fuel,
  food,
  rest,
  mechanic;

  String get apiValue => name;

  String get label {
    switch (this) {
      case RoutePoiType.fuel:
        return 'Fuel';
      case RoutePoiType.food:
        return 'Food';
      case RoutePoiType.rest:
        return 'Rest';
      case RoutePoiType.mechanic:
        return 'Mechanic';
    }
  }

  static RoutePoiType fromApi(String? value) {
    switch (value) {
      case 'food':
        return RoutePoiType.food;
      case 'rest':
        return RoutePoiType.rest;
      case 'mechanic':
        return RoutePoiType.mechanic;
      case 'fuel':
      default:
        return RoutePoiType.fuel;
    }
  }
}

class RouteWaypoint {
  const RouteWaypoint({required this.lat, required this.lng});

  final double lat;
  final double lng;

  Map<String, dynamic> toJson() => {'lat': lat, 'lng': lng};
}

class RoutePoi {
  const RoutePoi({
    required this.id,
    required this.name,
    required this.type,
    required this.lat,
    required this.lng,
    required this.distanceKm,
    required this.navigationUrl,
  });

  final String id;
  final String name;
  final RoutePoiType type;
  final double lat;
  final double lng;
  final double distanceKm;
  final String navigationUrl;

  factory RoutePoi.fromMap(Map<String, dynamic> map) {
    final lat = (map['lat'] as num).toDouble();
    final lng = (map['lng'] as num).toDouble();
    return RoutePoi(
      id: (map['id'] ?? '').toString(),
      name: (map['name'] ?? 'Stop').toString(),
      type: RoutePoiType.fromApi(map['type']?.toString()),
      lat: lat,
      lng: lng,
      distanceKm: (map['distanceKm'] as num?)?.toDouble() ?? 0.0,
      navigationUrl: (map['navigationUrl'] ??
              'https://www.google.com/maps/dir/?api=1&destination=$lat,$lng')
          .toString(),
    );
  }
}

/// Fetches OpenStreetMap points of interest along a route segment via the
/// backend's cached `/api/routes/pois` endpoint and caches results in memory
/// per quantized route segment so location updates never re-trigger requests.
class RoutePoiService {
  RoutePoiService({
    ApiClient? apiClient,
    DateTime Function()? clock,
  })  : _apiClient = apiClient ?? ApiClient(),
        _clock = clock ?? DateTime.now;

  final ApiClient _apiClient;
  final DateTime Function() _clock;
  final Map<String, ({List<RoutePoi> pois, DateTime expiresAt})> _cache = {};

  static const Duration cacheTtl = Duration(hours: 6);

  @visibleForTesting
  static String segmentKey(List<RouteWaypoint> waypoints) {
    final quantized = <String>[];
    for (final wp in waypoints) {
      final token = '${wp.lat.toStringAsFixed(2)},${wp.lng.toStringAsFixed(2)}';
      if (quantized.isEmpty || quantized.last != token) {
        quantized.add(token);
      }
    }
    return quantized.join('|');
  }

  Future<List<RoutePoi>> fetchPoisAlongRoute({
    required List<RouteWaypoint> waypoints,
    int limitPerType = 5,
  }) async {
    if (waypoints.isEmpty) return const [];

    final key = '${segmentKey(waypoints)}:$limitPerType';
    final cached = _cache[key];
    if (cached != null && cached.expiresAt.isAfter(_clock())) {
      return cached.pois;
    }

    final res = await _apiClient.post(
      '/api/routes/pois',
      body: {
        'waypoints': waypoints.map((w) => w.toJson()).toList(),
        'types': RoutePoiType.values.map((t) => t.apiValue).toList(),
        'limitPerType': limitPerType,
      },
    );

    final rawPois = (res is Map ? res['pois'] as List? : null) ?? const [];
    final pois = rawPois
        .whereType<Map<String, dynamic>>()
        .map(RoutePoi.fromMap)
        .toList(growable: false);

    _cache[key] = (pois: pois, expiresAt: _clock().add(cacheTtl));
    return pois;
  }
}
