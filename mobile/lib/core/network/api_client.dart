import 'package:dio/dio.dart';
import '../config/app_config.dart';
import 'token_storage.dart';

class ApiException implements Exception {
  final String code;
  final String message;
  final int? statusCode;

  ApiException({required this.code, required this.message, this.statusCode});

  @override
  String toString() => message;
}

class ApiClient {
  final TokenStorage tokenStorage;
  late final Dio dio;
  bool _refreshing = false;

  ApiClient({required this.tokenStorage, String? baseUrl}) {
    dio = Dio(
      BaseOptions(
        baseUrl: baseUrl ?? AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(seconds: 25),
        headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      ),
    );

    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final token = await tokenStorage.getAccessToken();
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          handler.next(options);
        },
        onError: (err, handler) async {
          final status = err.response?.statusCode;
          final path = err.requestOptions.path;
          if (status == 401 && !_refreshing && !path.contains('/auth/login') && !path.contains('/auth/refresh')) {
            final refreshToken = await tokenStorage.getRefreshToken();
            if (refreshToken != null && refreshToken.isNotEmpty) {
              _refreshing = true;
              try {
                final refreshRes = await Dio(BaseOptions(
                  baseUrl: dio.options.baseUrl,
                  connectTimeout: const Duration(seconds: 15),
                  receiveTimeout: const Duration(seconds: 25),
                )).post(
                  '/auth/refresh',
                  data: {'refreshToken': refreshToken},
                );
                final data = refreshRes.data['data'] as Map<String, dynamic>;
                await tokenStorage.saveTokens(
                  accessToken: data['accessToken'] as String,
                  refreshToken: data['refreshToken'] as String,
                );
                final opts = err.requestOptions;
                opts.headers['Authorization'] = 'Bearer ${data['accessToken']}';
                final retried = await dio.fetch(opts);
                _refreshing = false;
                return handler.resolve(retried);
              } catch (e) {
                _refreshing = false;
                // Only an explicit rejection (401/403) means the session is
                // dead. Timeouts, 5xx and network errors keep the tokens so a
                // transient failure can't silently log the user out.
                final refreshStatus = (e is DioException) ? e.response?.statusCode : null;
                if (refreshStatus == 401 || refreshStatus == 403) {
                  await tokenStorage.clearTokens();
                }
              }
            }
          }
          handler.next(err);
        },
      ),
    );
  }

  ApiException parseError(Object err) {
    if (err is DioException) {
      final data = err.response?.data;
      if (data is Map<String, dynamic> && data['error'] is Map<String, dynamic>) {
        final e = data['error'] as Map<String, dynamic>;
        return ApiException(
          code: (e['code'] ?? 'API_ERROR').toString(),
          message: (e['message'] ?? 'Request failed').toString(),
          statusCode: err.response?.statusCode,
        );
      }
      return ApiException(
        code: 'NETWORK_ERROR',
        message: err.message ?? 'Could not reach MembaPay server',
        statusCode: err.response?.statusCode,
      );
    }
    return ApiException(code: 'UNKNOWN_ERROR', message: err.toString());
  }
}

