import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'core/di/service_locator.dart';
import 'core/l10n/app_strings.dart';
import 'core/router/app_router.dart';
import 'core/theme/app_theme.dart';
import 'features/auth/auth_cubit.dart';
import 'features/dashboard/dashboard_cubit.dart';
import 'features/members/members_cubit.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await setupServiceLocator();
  runApp(const MembaPayApp());
}

class MembaPayApp extends StatefulWidget {
  const MembaPayApp({super.key});

  @override
  State<MembaPayApp> createState() => _MembaPayAppState();
}

class _MembaPayAppState extends State<MembaPayApp> {
  late final AuthCubit _authCubit = sl<AuthCubit>();
  late final _router = createAppRouter(_authCubit);

  @override
  void dispose() {
    _authCubit.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MultiBlocProvider(
      providers: [
        BlocProvider.value(value: _authCubit),
        BlocProvider.value(value: sl<LocaleCubit>()),
        BlocProvider(create: (_) => sl<DashboardCubit>()),
        BlocProvider(create: (_) => sl<MembersCubit>()),
      ],
      child: MaterialApp.router(
        title: 'RISA Membership',
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        routerConfig: _router,
      ),
    );
  }
}
