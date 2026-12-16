import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:membapay/core/di/service_locator.dart';
import 'package:membapay/core/l10n/app_strings.dart';
import 'package:membapay/features/payments/member_statement_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../support/stub_api.dart';

Map<String, dynamic> _statement() => {
      'summary': {
        'openingBalanceMinor': '0',
        'closingBalanceMinor': '10000',
        'chargesMinor': '10000',
        'penaltiesMinor': '0',
        'waivedMinor': '0',
        'paymentsMinor': '0',
        'reversedMinor': '0',
        'creditReceivedMinor': '2500',
        'creditAllocatedMinor': '0',
        'creditRefundedMinor': '0',
      },
      'entries': [
        {
          'type': 'CHARGE',
          'date': '2026-01-01',
          'description': 'January installment',
          'deltaMinor': '10000',
          'balanceAfterMinor': '10000',
        },
      ],
    };

StubApi buildStatementApi() {
  return StubApi((req) {
    switch ('${req.method} ${req.path}') {
      case 'GET /members/m1/statement':
        return StubResponse.ok(_statement());
      case 'GET /members/m1':
        return StubResponse.ok({
          'id': 'm1',
          'fullName': 'Abebe Bikila',
          'memberNumber': 'M-001',
          'creditMinor': '2500',
        });
      case 'POST /payments/apply-credit':
        return StubResponse.ok({
          'appliedMinor': '2000',
          'stayedAsCreditMinor': '500',
          'occurrenceCount': 2,
        });
      default:
        return StubResponse.error(
          404,
          'NOT_FOUND',
          'No stub for ${req.method} ${req.path}',
        );
    }
  });
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  tearDown(() async {
    await sl.reset();
  });

  testWidgets('renders the statement summary, entries and credit balance',
      (tester) async {
    final api = buildStatementApi();
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const MemberStatementScreen(memberId: 'm1'),
      localeCubit: locale,
    );

    expect(find.text('Member Statement'), findsOneWidget);
    expect(find.text('Abebe Bikila • M-001'), findsOneWidget);

    expect(find.text('Opening balance'), findsOneWidget);
    expect(find.text('Closing balance'), findsOneWidget);
    // Summary tile + the CHARGE entry label both read "Installment due".
    expect(find.text('Installment due'), findsNWidgets(2));
    expect(find.text('2026-01-01 • January installment'), findsOneWidget);
    expect(find.text('+100.00 Birr'), findsOneWidget);

    expect(find.text('Credit Balance: 25.00 Birr'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'Apply Credit'), findsOneWidget);
  });

  testWidgets('applies member credit and reloads the statement',
      (tester) async {
    final api = buildStatementApi();
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const MemberStatementScreen(memberId: 'm1'),
      localeCubit: locale,
    );

    // Open the confirmation dialog from the credit section.
    await tester.tap(find.widgetWithText(FilledButton, 'Apply Credit'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);

    // Confirm.
    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.byType(FilledButton),
      ),
    );
    await tester.pumpAndSettle();

    final posts = api.calls('POST', '/payments/apply-credit');
    expect(posts, hasLength(1));
    expect(posts.single.jsonBody['memberId'], 'm1');
    expect(posts.single.jsonBody.containsKey('amountMinor'), isFalse);

    // Result dialog with the three typed counters.
    expect(find.text('Applied to installments'), findsOneWidget);
    expect(find.text('20.00 Birr'), findsOneWidget);
    expect(find.text('Stayed as credit'), findsOneWidget);
    expect(find.text('5.00 Birr'), findsOneWidget);
    expect(find.text('Open charges'), findsOneWidget);
    expect(find.text('2'), findsOneWidget);

    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text('Done'),
      ),
    );
    await tester.pumpAndSettle();

    // Initial load + reload after applying credit.
    expect(api.count('GET', '/members/m1/statement'), 2);
    expect(api.count('GET', '/members/m1'), 2);
  });
}
