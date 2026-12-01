import 'package:get_it/get_it.dart';
import '../l10n/app_strings.dart';
import '../network/api_client.dart';
import '../network/token_storage.dart';
import '../../features/auth/auth_cubit.dart';
import '../../features/auth/auth_repository.dart';
import '../../features/dashboard/dashboard_cubit.dart';
import '../../features/members/members_cubit.dart';
import '../../features/payments/payments_repository.dart';
import '../../features/reports/reports_repository.dart';
import '../../features/settings/settings_repository.dart';
import '../../features/sms/sms_repository.dart';

final sl = GetIt.instance;

Future<void> setupServiceLocator() async {
  if (sl.isRegistered<TokenStorage>()) return;

  sl.registerLazySingleton<TokenStorage>(() => TokenStorage());
  sl.registerLazySingleton<ApiClient>(() => ApiClient(tokenStorage: sl()));
  sl.registerLazySingleton<LocaleCubit>(() => LocaleCubit());

  sl.registerLazySingleton<AuthRepository>(() => AuthRepository(api: sl(), storage: sl()));
  sl.registerLazySingleton<DashboardRepository>(() => DashboardRepository(sl()));
  sl.registerLazySingleton<MembersRepository>(() => MembersRepository(sl()));
  sl.registerLazySingleton<PaymentsRepository>(() => PaymentsRepository(sl()));
  sl.registerLazySingleton<SmsRepository>(() => SmsRepository(sl()));
  sl.registerLazySingleton<ReportsRepository>(() => ReportsRepository(sl()));
  sl.registerLazySingleton<SettingsRepository>(() => SettingsRepository(sl()));

  sl.registerFactory<AuthCubit>(() => AuthCubit(sl()));
  sl.registerFactory<DashboardCubit>(() => DashboardCubit(sl()));
  sl.registerFactory<MembersCubit>(() => MembersCubit(sl()));
}

