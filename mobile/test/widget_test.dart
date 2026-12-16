import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:membapay/core/l10n/app_strings.dart';
import 'package:membapay/core/theme/app_theme.dart';
import 'package:membapay/core/utils/money_format.dart';
import 'package:membapay/features/auth/auth_cubit.dart';
import 'package:membapay/features/auth/auth_repository.dart';
import 'package:membapay/features/auth/login_screen.dart';

class _MockAuthRepo extends Mock implements AuthRepository {}

void main() {
  test('MoneyFormat formats minor units accurately without floating point', () {
    expect(MoneyFormat.formatMinor('125050'), '1,250.50 Birr');
    expect(MoneyFormat.formatMinor(0), '0.00 Birr');
    expect(MoneyFormat.toMinorString('125.50'), '12550');
    expect(MoneyFormat.toMinorString('100'), '10000');
    expect(MoneyFormat.toMinorString('abc'), isNull);
  });

  test('AppStrings supports English and Afaan Oromoo localization', () {
    expect(AppStrings.of('en').adminLogin, 'Admin Login');
    expect(AppStrings.of('om').adminLogin, 'Seensa Bulchaa');
    expect(AppStrings.of('om').members, 'Miseensota');
  });

  test('AppStrings sendResultSummary formats the bulk-send result', () {
    expect(AppStrings.of('en').sendResultSummary(5, 2), 'Queued: 5 • Skipped: 2');
    expect(AppStrings.of('om').sendResultSummary(5, 2), 'Qaybtii: 5 • Harsaleen: 2');
  });

  testWidgets('LoginScreen validates empty fields and renders MembaPay branding', (tester) async {
    final repo = _MockAuthRepo();
    final authCubit = AuthCubit(repo);
    final localeCubit = LocaleCubit();

    await tester.pumpWidget(
      MultiBlocProvider(
        providers: [
          BlocProvider.value(value: authCubit),
          BlocProvider.value(value: localeCubit),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: const LoginScreen(),
        ),
      ),
    );

    expect(find.text('RISA Membership'), findsOneWidget);
    expect(find.text('Sign In'), findsOneWidget);

    await tester.tap(find.text('Sign In'));
    await tester.pump();
    expect(find.text('Required'), findsNWidgets(2));

    await authCubit.close();
    await localeCubit.close();
  });
}
