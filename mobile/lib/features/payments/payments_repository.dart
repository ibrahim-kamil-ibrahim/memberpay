import '../../core/network/api_client.dart';

class PaymentsRepository {
  final ApiClient api;
  PaymentsRepository(this.api);

  Future<List<Map<String, dynamic>>> listSchedules({String? memberId, String? status}) async {
    try {
      final res = await api.dio.get('/schedules', queryParameters: {
        'memberId': ?memberId,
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
        'from': ?from,
        'to': ?to,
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

  Future<List<Map<String, dynamic>>> listPayments({
    String? memberId,
    String? type,
    String? reversed, // 'true' | 'false'
  }) async {
    try {
      final res = await api.dio.get('/payments', queryParameters: {
        'memberId': ?memberId,
        if (type != null && type != 'ALL') 'type': type,
        'reversed': ?reversed,
        'pageSize': 100,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getPayment(String id) async {
    try {
      final res = await api.dio.get('/payments/$id');
      return Map<String, dynamic>.from(res.data['data'] as Map);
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

  /// Reverses a payment: undoes its allocations and refunds available credit.
  Future<Map<String, dynamic>> reversePayment(String paymentId, {required String reason}) async {
    try {
      final res = await api.dio.post('/payments/$paymentId/reverse', data: {'reason': reason});
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Applies the member's credit balance directly to open charges.
  Future<Map<String, dynamic>> applyMemberCredit(String memberId, {String? amountMinor}) async {
    try {
      final res = await api.dio.post('/payments/apply-credit', data: {
        'memberId': memberId,
        'amountMinor': ?amountMinor,
      });
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listOccurrencesForPayment(String memberId) async {
    try {
      final res = await api.dio.get('/schedules/occurrences', queryParameters: {
        'view': 'all',
        'memberId': memberId,
        'pageSize': 200,
      });
      final items = res.data['data']['items'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getPaymentMethods() async {
    try {
      final res = await api.dio.get('/settings/payment-methods');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updatePaymentMethods(List<String> custom) async {
    try {
      await api.dio.put('/settings/payment-methods', data: {'custom': custom});
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listPenalties({String? memberId}) async {
    try {
      final res = await api.dio.get('/penalties', queryParameters: {
        'memberId': ?memberId,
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

  Future<Map<String, dynamic>> getPenaltyRule(String id) async {
    try {
      final res = await api.dio.get('/penalties/rules/$id');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> updatePenaltyRule(String id, Map<String, dynamic> payload) async {
    try {
      await api.dio.put('/penalties/rules/$id', data: payload);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> deletePenaltyRule(String id) async {
    try {
      await api.dio.delete('/penalties/rules/$id');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> setPenaltyRuleEnabled(String id, {required bool enabled}) async {
    try {
      await api.dio.post('/penalties/rules/$id/${enabled ? 'activate' : 'deactivate'}');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> restorePenaltyRule(String id) async {
    try {
      await api.dio.post('/penalties/rules/$id/restore');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Dry-run: what would this rule charge for a given overdue installment?
  Future<Map<String, dynamic>> previewPenaltyRule(Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.post('/penalties/rules/preview', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> waivePenalty(String penaltyId, {String? amountMinor, bool waiveAll = false, required String reason}) async {
    try {
      await api.dio.post('/penalties/$penaltyId/waive', data: {
        'amountMinor': ?amountMinor,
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

