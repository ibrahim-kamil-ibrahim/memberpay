import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'auth_repository.dart';

abstract class AuthState extends Equatable {
  @override
  List<Object?> get props => [];
}

class AuthInitial extends AuthState {}

class AuthLoading extends AuthState {}

class AuthAuthenticated extends AuthState {
  final AdminProfile admin;
  AuthAuthenticated(this.admin);
  @override
  List<Object?> get props => [admin.id, admin.username];
}

class AuthUnauthenticated extends AuthState {
  final String? error;
  AuthUnauthenticated({this.error});
  @override
  List<Object?> get props => [error];
}

class AuthCubit extends Cubit<AuthState> {
  final AuthRepository repo;
  AuthCubit(this.repo) : super(AuthInitial());

  Future<void> checkSession() async {
    emit(AuthLoading());
    final admin = await repo.restoreSession();
    if (admin != null) {
      emit(AuthAuthenticated(admin));
    } else {
      emit(AuthUnauthenticated());
    }
  }

  Future<void> login(String username, String password) async {
    emit(AuthLoading());
    try {
      final admin = await repo.login(username, password);
      emit(AuthAuthenticated(admin));
    } catch (e) {
      emit(AuthUnauthenticated(error: e.toString()));
    }
  }

  Future<void> logout() async {
    await repo.logout();
    emit(AuthUnauthenticated());
  }
}

