import 'dart:io';
import 'package:dio/dio.dart';
import 'package:path_provider/path_provider.dart';
import '../../core/network/api_client.dart';

class ReportsRepository {
  final ApiClient api;
  ReportsRepository(this.api);

  Future<Map<String, dynamic>> fetchReport({required String period, String? from, String? to}) async {
    try {
      final res = await api.dio.get('/reports', queryParameters: {
        'period': period,
        if (from != null) 'from': from,
        if (to != null) 'to': to,
      });
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<File> downloadExport({required String format, required String period, String? from, String? to}) async {
    try {
      final dir = await getTemporaryDirectory();
      final ext = format == 'pdf' ? 'pdf' : 'xlsx';
      final filePath = '${dir.path}/membapay-report-$period.$ext';
      await api.dio.download(
        '/reports/export/$format',
        filePath,
        queryParameters: {
          'period': period,
          if (from != null) 'from': from,
          if (to != null) 'to': to,
        },
        options: Options(responseType: ResponseType.bytes),
      );
      return File(filePath);
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

