import 'dart:convert';

import 'package:dio/dio.dart';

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

  Map<String, dynamic> toJson() => {
        'id': id,
        'username': username,
        'fullName': fullName,
        'email': email,
        'activeSessions': activeSessions,
      };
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
      final profile = AdminProfile.fromJson(data['admin'] as Map<String, dynamic>);
      await storage.saveProfile(jsonEncode(profile.toJson()));
      return profile;
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Restores the session on app open.
  ///
  /// Fast path: if the stored access token is not expired yet (`exp` decoded
  /// locally) and a cached profile exists, return it immediately — no network
  /// round-trip — and refresh `/auth/me` in the background.
  ///
  /// Returns `null` only when there is no token, the server explicitly
  /// rejects it (401/403 after a refresh attempt), or no profile can be
  /// recovered at all. Transient failures (cold start, timeout, 5xx) keep
  /// the session alive instead of forcing a re-login.
  Future<AdminProfile?> restoreSession() async {
    String? token;
    try {
      token = await storage.getAccessToken();
    } catch (_) {
      token = null; // secure-storage read error: fall through to login
    }
    if (token == null || token.isEmpty) return null;

    final exp = _jwtExp(token);
    if (exp != null && DateTime.now().isBefore(exp)) {
      final cached = await _readCachedProfile();
      if (cached != null) {
        _refreshProfileInBackground();
        return cached;
      }
    }

    // Token expired locally, or no cached profile: ask the server. A 401 here
    // triggers the refresh interceptor, which retries with a fresh token.
    try {
      final res = await api.dio.get('/auth/me');
      final profile = AdminProfile.fromJson(res.data['data'] as Map<String, dynamic>);
      await storage.saveProfile(jsonEncode(profile.toJson()));
      return profile;
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 401 || status == 403) return null; // server revoked it
      return _readCachedProfile(); // transient failure: keep the session
    } catch (_) {
      return _readCachedProfile();
    }
  }

  /// Decodes the `exp` claim of a JWT without any network call.
  DateTime? _jwtExp(String token) {
    try {
      final parts = token.split('.');
      if (parts.length != 3) return null;
      final payload = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))));
      final exp = (payload as Map<String, dynamic>)['exp'];
      if (exp is! num) return null;
      return DateTime.fromMillisecondsSinceEpoch(exp.toInt() * 1000);
    } catch (_) {
      return null; // not a decodable JWT → fall back to the server check
    }
  }

  Future<AdminProfile?> _readCachedProfile() async {
    try {
      final raw = await storage.getProfile();
      if (raw == null || raw.isEmpty) return null;
      return AdminProfile.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  /// Silently updates the cached profile after an instant local restore.
  void _refreshProfileInBackground() {
    api.dio.get('/auth/me').then((res) async {
      final profile = AdminProfile.fromJson(res.data['data'] as Map<String, dynamic>);
      await storage.saveProfile(jsonEncode(profile.toJson()));
    }).catchError((_) {}); // best-effort cache refresh only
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

