import '../core/api_client.dart';
import '../models/shipment_template.dart';

class ShipmentTemplateRepository {
  static const int maxTemplates = 25;

  ShipmentTemplateRepository({ApiClient? apiClient})
      : _apiClient = apiClient ?? ApiClient();

  final ApiClient _apiClient;

  Future<List<ShipmentTemplate>> fetchAll() async {
    final res = await _apiClient.get('/api/saved-items/templates');
    if (res is Map<String, dynamic>) {
      final raw = res['templates'] as List? ?? const [];
      return raw
          .whereType<Map<String, dynamic>>()
          .map(ShipmentTemplate.fromMap)
          .toList();
    }
    return const [];
  }

  Future<ShipmentTemplate> create(ShipmentTemplate template) async {
    final res = await _apiClient.post(
      '/api/saved-items/templates',
      body: template.toPayload(),
    );
    if (res is Map<String, dynamic> && res['template'] is Map<String, dynamic>) {
      return ShipmentTemplate.fromMap(res['template'] as Map<String, dynamic>);
    }
    throw StateError('Unexpected response creating shipment template');
  }

  Future<ShipmentTemplate> update(ShipmentTemplate template) async {
    final res = await _apiClient.patch(
      '/api/saved-items/templates/${template.id}',
      body: template.toPayload(),
    );
    if (res is Map<String, dynamic> && res['template'] is Map<String, dynamic>) {
      return ShipmentTemplate.fromMap(res['template'] as Map<String, dynamic>);
    }
    throw StateError('Unexpected response updating shipment template');
  }

  Future<void> delete(String id) async {
    await _apiClient.delete('/api/saved-items/templates/$id');
  }
}
