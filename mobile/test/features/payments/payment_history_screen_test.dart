import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:membapay/core/di/service_locator.dart';
import 'package:membapay/core/l10n/app_strings.dart';
import 'package:membapay/features/payments/payment_history_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../support/stub_api.dart';

const _activePayment = {
  'id': 'p1',
  'memberId': 'm1',
  'memberName': 'Abebe Bikila',
  'receiptNumber': 'RCP-001',
  'amountMinor': '5000',
  'method': 'CASH',
  'paymentDate': '2026-01-05',
  'type': 'FULL',
};

const _reversedPayment = {
  'id': 'p2',
  'memberId': 'm2',
  'memberName': 'Sara Ahmed',
  'receiptNumber': 'RCP-002',
  'amountMinor': '2500',
  'method': 'BANK_TRANSFER',
  'paymentDate': '2026-01-06',
  'type': 'PARTIAL',
  'reversedAt': '2026-01-07T10:00:00.000Z',
  'reversalReason': 'Duplicate',
};

StubApi buildHistoryApi({List<Map<String, dynamic>>? payments}) {
  return StubApi((req) {
    switch ('${req.method} ${req.path}') {
      case 'GET /payments':
        return StubResponse.ok({
          'items': payments ?? const [_activePayment],
          'total': (payments ?? const [_activePayment]).length,
        });
      case 'GET /payments/p1':
        return StubResponse.ok({
          ..._activePayment,
          'allocations': [
            {
              'occurrenceId': 'occ1',
              'amountMinor': '5000',
              'principalMinor': '5000',
              'penaltyMinor': '0',
            },
          ],
        });
      case 'POST /payments/p1/reverse':
        return StubResponse.ok({'id': 'p1'});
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

  testWidgets('renders typed payment rows, totals and reversal state',
      (tester) async {
    final api = buildHistoryApi(
      payments: const [_activePayment, _reversedPayment],
    );
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const PaymentHistoryScreen(),
      localeCubit: locale,
    );

    expect(find.text('Abebe Bikila'), findsOneWidget);
    expect(find.text('Sara Ahmed'), findsOneWidget);
    expect(find.text('CASH • 2026-01-05 • RCP-001'), findsOneWidget);
    expect(find.text('BANK_TRANSFER • 2026-01-06 • RCP-002'), findsOneWidget);
    expect(find.text('50.00 Birr'), findsOneWidget);
    expect(find.text('25.00 Birr'), findsOneWidget);
    expect(find.text('75.00 Birr'), findsOneWidget);
    expect(find.text('2 Transactions'), findsOneWidget);

    // Type badges come from PaymentRecord.type / typeLabel. Scope to the list
    // because the filter row also shows "FULL" / "PARTIAL" chips.
    final list = find.byType(ListView);
    expect(find.descendant(of: list, matching: find.text('FULL')), findsOneWidget);
    expect(find.descendant(of: list, matching: find.text('PARTIAL')), findsOneWidget);

    // Reversed badge in the list plus the "Reversed" filter chip.
    expect(find.descendant(of: list, matching: find.text('Reversed')), findsOneWidget);
    expect(find.text('Reversed'), findsNWidgets(2));
    expect(find.byIcon(Icons.undo), findsOneWidget);
  });

  testWidgets('reverses a payment from the detail sheet and reloads the list',
      (tester) async {
    final api = buildHistoryApi();
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const PaymentHistoryScreen(),
      localeCubit: locale,
    );

    // Open the detail bottom sheet.
    await tester.tap(find.text('Abebe Bikila'));
    await tester.pumpAndSettle();

    final sheet = find.byType(DraggableScrollableSheet);
    expect(find.descendant(of: sheet, matching: find.text('FULL')), findsOneWidget);
    expect(
      find.descendant(of: sheet, matching: find.text('50.00 Birr')),
      findsNWidgets(2), // header + allocation
    );
    expect(
      find.descendant(of: sheet, matching: find.text('Reverse Payment')),
      findsOneWidget,
    );

    // Open the reason dialog.
    await tester.tap(
      find.descendant(of: sheet, matching: find.text('Reverse Payment')),
    );
    await tester.pumpAndSettle();

    expect(find.byType(AlertDialog), findsOneWidget);
    await tester.enterText(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.byType(TextField),
      ),
      'Duplicate entry',
    );
    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.byType(FilledButton),
      ),
    );
    await tester.pumpAndSettle();

    final posts = api.calls('POST', '/payments/p1/reverse');
    expect(posts, hasLength(1));
    expect(posts.single.jsonBody['reason'], 'Duplicate entry');

    expect(find.widgetWithText(SnackBar, 'Reversed'), findsOneWidget);
    // Initial load + reload after the reversal.
    expect(api.count('GET', '/payments'), 2);
    expect(api.count('GET', '/payments/p1'), 1);
  });
}
