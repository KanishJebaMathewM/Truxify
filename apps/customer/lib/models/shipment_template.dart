class ShipmentTemplate {
  const ShipmentTemplate({
    required this.id,
    required this.userId,
    required this.name,
    required this.goodsType,
    required this.weightKg,
    required this.lengthCm,
    required this.widthCm,
    required this.heightCm,
    required this.pickupAddress,
    required this.dropAddress,
    this.pickupLat,
    this.pickupLng,
    this.dropLat,
    this.dropLng,
    this.stacked = true,
    this.fragile = false,
  });

  final String id;
  final String userId;
  final String name;
  final String goodsType;
  final double weightKg;
  final double lengthCm;
  final double widthCm;
  final double heightCm;
  final String pickupAddress;
  final String dropAddress;
  final double? pickupLat;
  final double? pickupLng;
  final double? dropLat;
  final double? dropLng;
  final bool stacked;
  final bool fragile;

  factory ShipmentTemplate.fromMap(Map<String, dynamic> map) {
    return ShipmentTemplate(
      id: (map['id'] ?? '').toString(),
      userId: (map['user_id'] ?? '').toString(),
      name: (map['name'] ?? '').toString(),
      goodsType: (map['goods_type'] ?? 'Textile').toString(),
      weightKg: (map['weight_kg'] as num?)?.toDouble() ?? 0,
      lengthCm: (map['length_cm'] as num?)?.toDouble() ?? 0,
      widthCm: (map['width_cm'] as num?)?.toDouble() ?? 0,
      heightCm: (map['height_cm'] as num?)?.toDouble() ?? 0,
      pickupAddress: (map['pickup_address'] ?? '').toString(),
      dropAddress: (map['drop_address'] ?? '').toString(),
      pickupLat: (map['pickup_lat'] as num?)?.toDouble(),
      pickupLng: (map['pickup_lng'] as num?)?.toDouble(),
      dropLat: (map['drop_lat'] as num?)?.toDouble(),
      dropLng: (map['drop_lng'] as num?)?.toDouble(),
      stacked: map['stacked'] as bool? ?? true,
      fragile: map['fragile'] as bool? ?? false,
    );
  }

  Map<String, dynamic> toPayload() {
    return {
      'name': name,
      'goods_type': goodsType,
      'weight_kg': weightKg,
      'length_cm': lengthCm,
      'width_cm': widthCm,
      'height_cm': heightCm,
      'pickup_address': pickupAddress,
      'drop_address': dropAddress,
      if (pickupLat != null) 'pickup_lat': pickupLat,
      if (pickupLng != null) 'pickup_lng': pickupLng,
      if (dropLat != null) 'drop_lat': dropLat,
      if (dropLng != null) 'drop_lng': dropLng,
      'stacked': stacked,
      'fragile': fragile,
    };
  }
}
