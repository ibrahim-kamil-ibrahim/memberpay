import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:membapay/core/di/service_locator.dart';
import 'package:membapay/core/l10n/app_strings.dart';
import 'package:membapay/core/network/api_client.dart';
import 'package:membapay/core/network/token_storage.dart';
import 'package:membapay/core/theme/app_theme.dart';
import 'package:membapay/features/members/members_cubit.dart';
import 'package:membapay/features/payments/payments_repository.dart';

/// A request captured by [StubHttpAdapter].
class StubRequest {
  final String method;
  final String path;
  final Map<String, dynamic> query;
  final dynamic data;

  const StubRequest({
    required this.method,
    required this.path,
    required this.query,
    this.data,
  });

  String? queryValue(String key) => query[key]?.toString();

  Map<String, dynamic> get jsonBody =>
      data is Map ? Map<String, dynamic>.from(data as Map) : const {};

  @override
  String toString() => '$method $path';
}

/// A canned response returned by [StubHttpAdapter].
class StubResponse {
  final int statusCode;
  final Object? body;

  const StubResponse(this.statusCode, this.body);

  /// Wraps [data] in the API's `{ success, data }` envelope.
  factory StubResponse.ok(Object? data) =>
      StubResponse(200, {'success': true, 'data': data});

  factory StubResponse.error(int statusCode, String code, String message) =>
      StubResponse(statusCode, {
        'error': {'code': code, 'message': message},
      });
}

typedef StubHandler = FutureOr<StubResponse> Function(StubRequest request);

/// Dio adapter that never touches the network: every request is recorded and
/// answered by [StubApi.handler].
class StubHttpAdapter implements HttpClientAdapter {
  StubHttpAdapter(this.onRequest);

  final Future<StubResponse> Function(StubRequest request) onRequest;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final response = await onRequest(StubRequest(
      method: options.method.toUpperCase(),
      path: options.path,
      query: Map<String, dynamic>.from(options.queryParameters),
      data: options.data,
    ));
    return ResponseBody.fromString(
      jsonEncode(response.body),
      response.statusCode,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _StubTokenStorage extends TokenStorage {
  @override
  Future<String?> getAccessToken() async => null;

  @override
  Future<String?> getRefreshToken() async => null;

  @override
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
  }) async {}
}

/// A real [ApiClient] wired to a scripted handler, plus the real repositories
/// registered in GetIt.
class StubApi {
  StubApi(this.handler) {
    client = ApiClient(
      tokenStorage: _StubTokenStorage(),
      baseUrl: 'https://stub.test/api/v1',
    );
    client.dio.httpClientAdapter = StubHttpAdapter((request) async {
      requests.add(request);
      return handler(request);
    });
  }

  final StubHandler handler;
  final List<StubRequest> requests = [];
  late final ApiClient client;

  /// Every request made for [method] on [path] (query string excluded).
  List<StubRequest> calls(String method, String path) => requests
      .where((r) =>
          r.method.toUpperCase() == method.toUpperCase() && r.path == path)
      .toList();

  int count(String method, String path) => calls(method, path).length;

  /// Registers the real repositories backed by this stub client.
  void install() {
    if (sl.isRegistered<MembersRepository>()) sl.unregister<MembersRepository>();
    if (sl.isRegistered<PaymentsRepository>()) sl.unregister<PaymentsRepository>();
    sl.registerSingleton<MembersRepository>(MembersRepository(client));
    sl.registerSingleton<PaymentsRepository>(PaymentsRepository(client));
  }
}

/// Pumps [screen] on a tall surface so long forms do not overflow.
Future<void> pumpPaymentScreen(
  WidgetTester tester,
  Widget screen, {
  required LocaleCubit localeCubit,
}) async {
  tester.view.physicalSize = const Size(1200, 2600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    BlocProvider.value(
      value: localeCubit,
      child: MaterialApp(
        theme: AppTheme.light(),
        home: screen,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// Pumps a fixed number of frames.
///
/// Needed while an indeterminate progress indicator is on screen, because
/// [WidgetTester.pumpAndSettle] never settles against a repeating animation.
Future<void> pumpFrames(
  WidgetTester tester, {
  int frames = 10,
  Duration step = const Duration(milliseconds: 40),
}) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(step);
  }
}
