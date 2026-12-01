import '../../core/network/api_client.dart';

class SettingsRepository {
  final ApiClient api;
  SettingsRepository(this.api);

  Future<Map<String, dynamic>> getSmsProvider() async {
    try {
      final res = await api.dio.get('/settings/sms-provider');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updateSmsProvider(Map<String, dynamic> payload) async {
    try {
      await api.dio.put('/settings/sms-provider', data: payload);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getReminders() async {
    try {
      final res = await api.dio.get('/settings/reminders');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updateReminders(Map<String, dynamic> payload) async {
    try {
      await api.dio.put('/settings/reminders', data: payload);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getAdminProfile() async {
    try {
      final res = await api.dio.get('/admin/profile');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updateAdminProfile({String? fullName, String? email}) async {
    try {
      await api.dio.put('/admin/profile', data: {
        if (fullName != null) 'fullName': fullName,
        if (email != null) 'email': email,
      });
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

