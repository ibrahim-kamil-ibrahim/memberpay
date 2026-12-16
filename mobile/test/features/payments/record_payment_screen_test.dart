import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:membapay/core/di/service_locator.dart';
import 'package:membapay/core/l10n/app_strings.dart';
import 'package:membapay/features/payments/record_payment_screen.dart';
import 'package:membapay/shared/widgets/common_widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../support/stub_api.dart';

StubApi buildPaymentApi({
  List<Map<String, dynamic>>? occurrences,
  Map<String, dynamic>? recordResponse,
}) {
  return StubApi((req) {
    switch ('${req.method} ${req.path}') {
      case 'GET /members':
        return StubResponse.ok({
          'items': [
            {
              'id': 'm1',
              'fullName': 'Abebe Bikila',
              'memberNumber': 'M-001',
              'balance': {'totalOutstanding': '10000'},
            },
          ],
          'total': 1,
        });
      case 'GET /schedules':
        return StubResponse.ok({
          'items': [
            {
              'id': 'sch1',
              'name': 'Monthly',
              'frequency': 'MONTHLY',
              'defaultAmountMinor': '5000',
            },
          ],
          'total': 1,
        });
      case 'GET /schedules/occurrences':
        return StubResponse.ok({'items': occurrences ?? const []});
      case 'POST /payments':
        return StubResponse.ok(recordResponse ??
            {
              'payment': {
                'id': 'p1',
                'receiptNumber': 'RCP-9',
                'type': 'FULL',
                'amountMinor': '5000',
              },
              'creditMinor': '0',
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

/// Picks the single stubbed schedule and enters a plain decimal amount
/// (the auto-filled value includes the "Birr" suffix and is not parseable).
Future<void> selectScheduleAndAmount(WidgetTester tester) async {
  await tester.tap(find.text('Select Schedule 1'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('Monthly (MONTHLY)'));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextFormField).first, '50.00');
  await tester.pump();
}

Future<void> tapRecordButton(WidgetTester tester) async {
  final button = find.widgetWithText(AppPrimaryButton, 'Record Payment');
  await tester.ensureVisible(button);
  await tester.pumpAndSettle();
  await tester.tap(button);
  // The submit button keeps spinning while the result dialog is open, so
  // pumpAndSettle would never settle here.
  await pumpFrames(tester);
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  tearDown(() async {
    await sl.reset();
  });

  testWidgets('submits an OLDEST-first payment and confirms the type',
      (tester) async {
    final api = buildPaymentApi();
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const RecordPaymentScreen(),
      localeCubit: locale,
    );

    expect(find.text('Abebe Bikila (M-001)'), findsOneWidget);

    await selectScheduleAndAmount(tester);
    await tapRecordButton(tester);

    final body = api.calls('POST', '/payments').single.jsonBody;
    expect(body['memberId'], 'm1');
    expect(body['amountMinor'], '5000');
    expect(body['method'], 'CASH');
    expect(body['allocationMode'], 'OLDEST');
    expect(body['sendConfirmationSms'], isTrue);
    expect(body['idempotencyKey'], startsWith('mob-'));
    expect(body.containsKey('occurrenceIds'), isFalse);

    expect(find.text('Payment recorded'), findsOneWidget);
    expect(find.text('Receipt: RCP-9'), findsOneWidget);
    expect(find.text('Payment type: FULL'), findsOneWidget);
  });

  testWidgets('MANUAL mode lists only open installments and sends their ids',
      (tester) async {
    final api = buildPaymentApi(
      occurrences: [
        {
          'id': 'occ1',
          'dueDate': '2026-01-01',
          'amountMinor': '5000',
          'status': 'OPEN',
          'member': {'fullName': 'Abebe Bikila'},
        },
        {
          'id': 'occ2',
          'dueDate': '2025-12-01',
          'amountMinor': '3000',
          'status': 'PARTIALLY_PAID',
        },
        {
          'id': 'occ3',
          'dueDate': '2025-11-01',
          'amountMinor': '7000',
          'status': 'PAID',
        },
      ],
    );
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const RecordPaymentScreen(),
      localeCubit: locale,
    );
    await selectScheduleAndAmount(tester);

    await tester.tap(find.text('Select manually'));
    await tester.pumpAndSettle();

    expect(find.text('2026-01-01 • 50.00 Birr'), findsOneWidget);
    expect(find.text('2025-12-01 • 30.00 Birr'), findsOneWidget);
    expect(find.text('2025-11-01 • 70.00 Birr'), findsNothing);

    await tester.tap(find.byType(CheckboxListTile).first);
    await tester.pump();

    await tapRecordButton(tester);

    final body = api.calls('POST', '/payments').single.jsonBody;
    expect(body['allocationMode'], 'MANUAL');
    expect(body['occurrenceIds'], ['occ1']);
  });

  testWidgets('CREDIT mode explains the hold and submits the credit mode',
      (tester) async {
    final api = buildPaymentApi(
      recordResponse: {
        'payment': {
          'id': 'p2',
          'receiptNumber': 'RCP-10',
          'type': 'ADVANCE',
          'amountMinor': '5000',
        },
        'creditMinor': '1000',
      },
    );
    api.install();
    final locale = LocaleCubit();
    addTearDown(locale.close);

    await pumpPaymentScreen(
      tester,
      const RecordPaymentScreen(),
      localeCubit: locale,
    );
    await selectScheduleAndAmount(tester);

    await tester.tap(find.text('Hold as credit'));
    await tester.pumpAndSettle();

    expect(
      find.text(
        'Hold the full amount as member credit — nothing applied to installments.',
      ),
      findsOneWidget,
    );

    await tapRecordButton(tester);

    final body = api.calls('POST', '/payments').single.jsonBody;
    expect(body['allocationMode'], 'CREDIT');
    expect(body.containsKey('occurrenceIds'), isFalse);

    expect(find.text('Payment type: ADVANCE'), findsOneWidget);
    expect(find.text('Credit added: 10.00 Birr'), findsOneWidget);
  });
}
