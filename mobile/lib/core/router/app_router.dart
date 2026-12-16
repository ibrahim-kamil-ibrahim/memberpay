import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../features/auth/auth_cubit.dart';
import '../../features/auth/login_screen.dart';
import '../../features/auth/splash_screen.dart';
import '../../features/dashboard/dashboard_screen.dart';
import '../../features/members/member_detail_screen.dart';
import '../../features/members/member_form_screen.dart';
import '../../features/members/members_list_screen.dart';
import '../../features/payments/payment_calendar_screen.dart';
import '../../features/payments/payment_history_screen.dart';
import '../../features/payments/payments_hub_screen.dart';
import '../../features/payments/penalty_management_screen.dart';
import '../../features/payments/penalty_rule_editor_screen.dart';
import '../../features/payments/member_statement_screen.dart';
import '../../features/payments/record_payment_screen.dart';
import '../../features/payments/schedules_screen.dart';
import '../../features/reports/reports_screen.dart';
import '../../features/settings/admin_profile_screen.dart';
import '../../features/settings/settings_screen.dart';
import '../../features/sms/sms_center_screen.dart';
import '../../features/sms/sms_templates_screen.dart';
import '../l10n/app_strings.dart';

class _AuthRefreshStream extends ChangeNotifier {
  late final StreamSubscription<AuthState> _sub;
  _AuthRefreshStream(AuthCubit cubit) {
    _sub = cubit.stream.listen((_) => notifyListeners());
  }
  @override
  void dispose() {
    _sub.cancel();
    super.dispose();
  }
}

GoRouter createAppRouter(AuthCubit authCubit) {
  final refresh = _AuthRefreshStream(authCubit);

  return GoRouter(
    initialLocation: '/splash',
    refreshListenable: refresh,
    redirect: (context, state) {
      final authState = authCubit.state;
      final loc = state.matchedLocation;

      if (authState is AuthInitial || authState is AuthLoading) {
        return loc == '/splash' || loc == '/login' ? null : '/splash';
      }
      if (authState is AuthUnauthenticated) {
        return loc == '/login' ? null : '/login';
      }
      if (authState is AuthAuthenticated && (loc == '/splash' || loc == '/login')) {
        return '/home';
      }
      return null;
    },
    routes: [
      GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
      GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) {
          final s = AppStrings.of(context.watch<LocaleCubit>().state);
          return Scaffold(
            body: shell,
            bottomNavigationBar: NavigationBar(
              selectedIndex: shell.currentIndex,
              onDestinationSelected: (idx) => shell.goBranch(idx, initialLocation: idx == shell.currentIndex),
              destinations: [
                NavigationDestination(icon: const Icon(Icons.dashboard_outlined), selectedIcon: const Icon(Icons.dashboard_rounded), label: s.dashboard),
                NavigationDestination(icon: const Icon(Icons.people_outline), selectedIcon: const Icon(Icons.people_rounded), label: s.members),
                NavigationDestination(icon: const Icon(Icons.payments_outlined), selectedIcon: const Icon(Icons.payments_rounded), label: s.payments),
                NavigationDestination(icon: const Icon(Icons.settings_outlined), selectedIcon: const Icon(Icons.settings_rounded), label: s.settings),
              ],
            ),
          );
        },
        branches: [
          StatefulShellBranch(routes: [GoRoute(path: '/home', builder: (_, _) => const DashboardScreen())]),
          StatefulShellBranch(routes: [GoRoute(path: '/members', builder: (_, _) => const MembersListScreen())]),
          StatefulShellBranch(routes: [GoRoute(path: '/payments', builder: (_, _) => const PaymentsHubScreen())]),
          StatefulShellBranch(routes: [GoRoute(path: '/settings', builder: (_, _) => const SettingsScreen())]),
        ],
      ),
      GoRoute(path: '/members/add', builder: (_, _) => const MemberFormScreen()),
      GoRoute(
        path: '/members/:id',
        builder: (_, state) => MemberDetailScreen(memberId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: '/members/:id/edit',
        builder: (_, state) => MemberFormScreen(memberId: state.pathParameters['id']!),
      ),
      GoRoute(path: '/payments/calendar', builder: (_, _) => const PaymentCalendarScreen()),
      GoRoute(
        path: '/payments/schedules',
        builder: (_, state) => SchedulesScreen(memberId: state.uri.queryParameters['memberId']),
      ),
      GoRoute(
        path: '/payments/record',
        builder: (_, state) => RecordPaymentScreen(initialMemberId: state.uri.queryParameters['memberId']),
      ),
      GoRoute(path: '/payments/history', builder: (_, _) => const PaymentHistoryScreen()),
      GoRoute(path: '/payments/penalties', builder: (_, _) => const PenaltyManagementScreen()),
      GoRoute(
        path: '/payments/rules',
        builder: (_, state) => PenaltyRuleEditorScreen(ruleId: state.uri.queryParameters['ruleId']),
      ),
      GoRoute(
        path: '/members/:id/statement',
        builder: (_, state) => MemberStatementScreen(memberId: state.pathParameters['id']!),
      ),
      GoRoute(path: '/sms', builder: (_, _) => const SmsCenterScreen()),
      GoRoute(path: '/sms/templates', builder: (_, _) => const SmsTemplatesScreen()),
      GoRoute(path: '/reports', builder: (_, _) => const ReportsScreen()),
      GoRoute(path: '/settings/profile', builder: (_, _) => const AdminProfileScreen()),
    ],
  );
}
