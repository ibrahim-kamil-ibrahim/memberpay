import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/network/api_client.dart';

class DashboardRepository {
  final ApiClient api;
  DashboardRepository(this.api);

  Future<Map<String, dynamic>> fetchDashboard() async {
    try {
      final res = await api.dio.get('/dashboard');
      return Map<String, dynamic>.from(res.data['data'] as Map);
    } catch (e) {
      throw api.parseError(e);
    }
  }
}

abstract class DashboardState extends Equatable {
  @override
  List<Object?> get props => [];
}

class DashboardLoading extends DashboardState {}

class DashboardLoaded extends DashboardState {
  final Map<String, dynamic> data;
  DashboardLoaded(this.data);
  @override
  List<Object?> get props => [data];
}

class DashboardError extends DashboardState {
  final String message;
  DashboardError(this.message);
  @override
  List<Object?> get props => [message];
}

class DashboardCubit extends Cubit<DashboardState> {
  final DashboardRepository repo;
  DashboardCubit(this.repo) : super(DashboardLoading());

  Future<void> load() async {
    emit(DashboardLoading());
    try {
      final data = await repo.fetchDashboard();
      emit(DashboardLoaded(data));
    } catch (e) {
      emit(DashboardError(e.toString()));
    }
  }
}

