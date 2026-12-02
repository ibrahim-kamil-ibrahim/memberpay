import '../../core/network/api_client.dart';

class PaymentsRepository {
  final ApiClient api;
  PaymentsRepository(this.api);

  Future<List<Map<String, dynamic>>> listSchedules({String? memberId, String? status}) async {
    try {
      final res = await api.dio.get('/schedules', queryParameters: {
        if (memberId != null) 'memberId': memberId,
        if (status != null && status != 'ALL') 'status': status,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listOccurrences({String view = 'all', String? from, String? to}) async {
    try {
      final res = await api.dio.get('/schedules/occurrences', queryParameters: {
        'view': view,
        if (from != null) 'from': from,
        if (to != null) 'to': to,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> createSchedule(Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.post('/schedules', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> updateSchedule(String id, Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.put('/schedules/$id', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> scheduleAction(String id, String action, {String? reason}) async {
    try {
      await api.dio.post('/schedules/$id/$action', data: reason != null ? {'reason': reason} : {});
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listPayments({String? memberId}) async {
    try {
      final res = await api.dio.get('/payments', queryParameters: {
        if (memberId != null) 'memberId': memberId,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> recordPayment(Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.post('/payments', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listPenalties({String? memberId}) async {
    try {
      final res = await api.dio.get('/penalties', queryParameters: {
        if (memberId != null) 'memberId': memberId,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listPenaltyRules() async {
    try {
      final res = await api.dio.get('/penalties/rules');
      final items = res.data['data'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> createPenaltyRule(Map<String, dynamic> payload) async {
    try {
      await api.dio.post('/penalties/rules', data: payload);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> waivePenalty(String penaltyId, {String? amountMinor, bool waiveAll = false, required String reason}) async {
    try {
      await api.dio.post('/penalties/$penaltyId/waive', data: {
        if (amountMinor != null) 'amountMinor': amountMinor,
        'waiveAll': waiveAll,
        'reason': reason,
      });
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> markOccurrenceNotPaid(String occurrenceId) async {
    try {
      await api.dio.post('/schedules/occurrences/$occurrenceId/not-paid');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> grantExtension(String occurrenceId, {required String graceUntil, required String reason}) async {
    try {
      await api.dio.post('/schedules/occurrences/$occurrenceId/extend', data: {
        'graceUntil': graceUntil,
        'reason': reason,
      });
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

