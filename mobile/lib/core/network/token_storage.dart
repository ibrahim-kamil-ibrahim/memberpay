import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class TokenStorage {
  static const _accessKey = 'membapay_access_token';
  static const _refreshKey = 'membapay_refresh_token';
  static const _biometricKey = 'membapay_biometric_lock';
  static const _profileKey = 'membapay_admin_profile';

  final FlutterSecureStorage _storage = const FlutterSecureStorage();

  Future<void> saveTokens({required String accessToken, required String refreshToken}) async {
    await Future.wait([
      _storage.write(key: _accessKey, value: accessToken),
      _storage.write(key: _refreshKey, value: refreshToken),
    ]);
  }

  Future<String?> getAccessToken() => _storage.read(key: _accessKey);
  Future<String?> getRefreshToken() => _storage.read(key: _refreshKey);

  /// Cached admin profile (JSON) so the app can open instantly without
  /// waiting for `/auth/me`.
  Future<void> saveProfile(String json) => _storage.write(key: _profileKey, value: json);
  Future<String?> getProfile() => _storage.read(key: _profileKey);

  Future<void> clearTokens() async {
    await Future.wait([
      _storage.delete(key: _accessKey),
      _storage.delete(key: _refreshKey),
      _storage.delete(key: _profileKey),
    ]);
  }

  Future<bool> isBiometricEnabled() async {
    return (await _storage.read(key: _biometricKey)) == 'true';
  }

  Future<void> setBiometricEnabled(bool enabled) async {
    await _storage.write(key: _biometricKey, value: enabled ? 'true' : 'false');
  }
}

