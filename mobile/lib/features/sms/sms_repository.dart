import '../../core/network/api_client.dart';

class SmsRepository {
  final ApiClient api;
  SmsRepository(this.api);

  Future<List<Map<String, dynamic>>> listLogs({String? status}) async {
    try {
      final res = await api.dio.get('/sms/logs', queryParameters: {
        if (status != null && status != 'ALL') 'status': status,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getStats() async {
    try {
      final res = await api.dio.get('/sms/stats');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> sendManualSms(Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.post('/sms/send', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listTemplates() async {
    try {
      final res = await api.dio.get('/sms/templates');
      final items = res.data['data'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updateTemplate(String id, {String? body, bool? enabled}) async {
    try {
      await api.dio.put('/sms/templates/$id', data: {
        if (body != null) 'body': body,
        if (enabled != null) 'enabled': enabled,
      });
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

