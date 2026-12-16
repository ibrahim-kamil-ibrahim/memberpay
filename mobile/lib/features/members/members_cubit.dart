import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/network/api_client.dart';

class MembersRepository {
  final ApiClient api;
  MembersRepository(this.api);

  Future<Map<String, dynamic>> listMembers({String? search, String? status, int page = 1, int pageSize = 50}) async {
    try {
      final res = await api.dio.get('/members', queryParameters: {
        if (search != null && search.isNotEmpty) 'q': search,
        if (status != null && status != 'ALL') 'status': status,
        'page': page,
        'pageSize': pageSize,
      });
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getMemberSummary(String id) async {
    try {
      final res = await api.dio.get('/members/$id/summary');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> getMember(String id) async {
    try {
      final res = await api.dio.get('/members/$id');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Chronological running-balance ledger for the member.
  Future<Map<String, dynamic>> getMemberStatement(String id, {String? from, String? to}) async {
    try {
      final res = await api.dio.get('/members/$id/statement', queryParameters: {
        'from': ?from,
        'to': ?to,
      });
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// SMS history for one member (paginated by the backend).
  Future<Map<String, dynamic>> listMemberSms(String id, {int page = 1, int pageSize = 50}) async {
    try {
      final res = await api.dio.get('/members/$id/sms', queryParameters: {'page': page, 'pageSize': pageSize});
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Phone numbers claimed by more than one member.
  Future<List<Map<String, dynamic>>> listDuplicatePhones() async {
    try {
      final res = await api.dio.get('/members/duplicates');
      final items = res.data['data'] as List? ?? [];
      return items.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> createMember(Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.post('/members', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<Map<String, dynamic>> updateMember(String id, Map<String, dynamic> payload) async {
    try {
      final res = await api.dio.put('/members/$id', data: payload);
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> archiveMember(String id) async {
    try {
      await api.dio.post('/members/$id/archive');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  Future<void> restoreMember(String id) async {
    try {
      await api.dio.post('/members/$id/restore');
    } catch (e) {
      throw api.parseError(e);
    }
  }

  /// Permanently deletes a member.
  ///
  /// The API refuses (HTTP 409) when the member still has payments, schedules,
  /// penalties or SMS logs — in that case the caller should offer Archive instead.
  Future<void> deleteMember(String id) async {
    try {
      await api.dio.delete('/members/$id');
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

abstract class MembersState extends Equatable {
  @override
  List<Object?> get props => [];
}

class MembersLoading extends MembersState {}

class MembersLoaded extends MembersState {
  final List<Map<String, dynamic>> items;
  final int total;
  final String statusFilter;
  final String search;

  MembersLoaded({
    required this.items,
    required this.total,
    this.statusFilter = 'ALL',
    this.search = '',
  });

  @override
  List<Object?> get props => [items, total, statusFilter, search];
}

class MembersError extends MembersState {
  final String message;
  MembersError(this.message);
  @override
  List<Object?> get props => [message];
}

class MembersCubit extends Cubit<MembersState> {
  final MembersRepository repo;
  String _status = 'ALL';
  String _search = '';

  MembersCubit(this.repo) : super(MembersLoading());

  Future<void> load({String? status, String? search}) async {
    if (status != null) _status = status;
    if (search != null) _search = search;
    emit(MembersLoading());
    try {
      final data = await repo.listMembers(status: _status, search: _search);
      final rawItems = (data['items'] as List? ?? []);
      final items = rawItems.map((e) => Map<String, dynamic>.from(e as Map)).toList();
      emit(MembersLoaded(
        items: items,
        total: (data['total'] as num?)?.toInt() ?? items.length,
        statusFilter: _status,
        search: _search,
      ));
    } catch (e) {
      emit(MembersError(e.toString()));
    }
  }
}

