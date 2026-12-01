import '../../core/network/api_client.dart';
import '../../core/network/token_storage.dart';

class AdminProfile {
  final String id;
  final String username;
  final String fullName;
  final String? email;
  final int activeSessions;

  AdminProfile({
    required this.id,
    required this.username,
    required this.fullName,
    this.email,
    this.activeSessions = 1,
  });

  factory AdminProfile.fromJson(Map<String, dynamic> json) => AdminProfile(
        id: json['id'].toString(),
        username: json['username'].toString(),
        fullName: json['fullName'].toString(),
        email: json['email']?.toString(),
        activeSessions: (json['activeSessions'] as num?)?.toInt() ?? 1,
      );
}

class AuthRepository {
  final ApiClient api;
  final TokenStorage storage;

  AuthRepository({required this.api, required this.storage});

  Future<bool> isInitialised() async {
    try {
      final res = await api.dio.get('/auth/setup-status');
      return (res.data['data']?['initialised'] as bool?) ?? true;
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<AdminProfile> login(String username, String password) async {
    try {
      final res = await api.dio.post('/auth/login', data: {'username': username, 'password': password});
      final data = res.data['data'] as Map<String, dynamic>;
      await storage.saveTokens(
        accessToken: data['accessToken'] as String,
        refreshToken: data['refreshToken'] as String,
      );
      return AdminProfile.fromJson(data['admin'] as Map<String, dynamic>);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<AdminProfile?> restoreSession() async {
    final token = await storage.getAccessToken();
    if (token == null || token.isEmpty) return null;
    try {
      final res = await api.dio.get('/auth/me');
      return AdminProfile.fromJson(res.data['data'] as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  Future<void> logout() async {
    final refresh = await storage.getRefreshToken();
    try {
      await api.dio.post('/auth/logout', data: {'refreshToken': refresh});
    } catch (_) {
      // Ignore network errors on logout
    }
    await storage.clearTokens();
  }

  Future<void> changePassword(String currentPassword, String newPassword) async {
    try {
      await api.dio.post('/auth/change-password', data: {
        'currentPassword': currentPassword,
        'newPassword': newPassword,
      });
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

