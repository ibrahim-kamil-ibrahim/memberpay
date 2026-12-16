import 'package:flutter_test/flutter_test.dart';
import 'package:membapay/features/payments/models/payment_models.dart';

void main() {
  group('PaymentRecord', () {
    test('parses money into BigInt without floating point loss', () {
      final record = PaymentRecord.fromJson({
        'id': 'p1',
        'amountMinor': '9007199254740993',
      });

      // Beyond double precision; BigInt must keep the exact value.
      expect(record.amountMinor, BigInt.parse('9007199254740993'));
    });

    test('exposes reversal state and display fallbacks', () {
      final active = PaymentRecord.fromJson({
        'id': 'p1',
        'memberName': 'Abebe Bikila',
        'method': 'CASH',
        'methodCustom': 'Cheque',
        'receiptNumber': 'RCP-001',
        'amountMinor': 5000,
        'type': 'FULL',
      });
      expect(active.isReversed, isFalse);
      expect(active.displayMethod, 'Cheque');
      expect(active.displayName, 'Abebe Bikila');
      expect(active.typeLabel, 'FULL');

      final reversed = PaymentRecord.fromJson({
        'id': 'p2',
        'receiptNumber': 'RCP-002',
        'amountMinor': '2500',
        'method': 'CASH',
        'reversedAt': '2026-01-07T10:00:00.000Z',
      });
      expect(reversed.isReversed, isTrue);
      expect(reversed.displayName, 'RCP-002');
      expect(reversed.typeLabel, 'LEGACY');
    });

    test('falls back to a generic title when nothing identifies the payment', () {
      final record = PaymentRecord.fromJson({'id': 'p3', 'amountMinor': '0'});
      expect(record.displayName, 'Payment');
      expect(record.displayMethod, '');
      expect(record.amountMinor, BigInt.zero);
    });
  });

  group('PaymentDetail', () {
    test('parses allocations with principal and penalty split', () {
      final detail = PaymentDetail.fromJson({
        'id': 'p1',
        'memberName': 'Abebe Bikila',
        'amountMinor': '5000',
        'allocations': [
          {
            'occurrenceId': 'occ1',
            'amountMinor': '4000',
            'principalMinor': '3500',
            'penaltyMinor': '500',
          },
        ],
      });

      expect(detail.payment.id, 'p1');
      expect(detail.allocations, hasLength(1));
      final allocation = detail.allocations.single;
      expect(allocation.occurrenceId, 'occ1');
      expect(allocation.amountMinor, BigInt.from(4000));
      expect(allocation.principalMinor, BigInt.from(3500));
      expect(allocation.penaltyMinor, BigInt.from(500));
    });

    test('tolerates a missing allocations list', () {
      final detail = PaymentDetail.fromJson({'id': 'p2', 'amountMinor': '100'});
      expect(detail.allocations, isEmpty);
    });
  });

  test('RecordPaymentResult reads the payment and credit', () {
    final result = RecordPaymentResult.fromJson({
      'payment': {
        'id': 'p1',
        'receiptNumber': 'RCP-009',
        'type': 'ADVANCE',
        'amountMinor': '5000',
      },
      'creditMinor': '1000',
    });

    expect(result.payment?.receiptNumber, 'RCP-009');
    expect(result.payment?.type, 'ADVANCE');
    expect(result.creditMinor, BigInt.from(1000));

    final empty = RecordPaymentResult.fromJson({'creditMinor': '0'});
    expect(empty.payment, isNull);
    expect(empty.creditMinor, BigInt.zero);
  });

  test('ApplyCreditResult reads applied, stayed and open counts', () {
    final result = ApplyCreditResult.fromJson({
      'appliedMinor': '2000',
      'stayedAsCreditMinor': '500',
      'occurrenceCount': 2,
    });

    expect(result.appliedMinor, BigInt.from(2000));
    expect(result.stayedAsCreditMinor, BigInt.from(500));
    expect(result.occurrenceCount, 2);
  });

  group('OpenInstallment', () {
    test('reads the nested member name', () {
      final installment = OpenInstallment.fromJson({
        'id': 'occ1',
        'dueDate': '2026-01-01',
        'amountMinor': '5000',
        'status': 'OPEN',
        'member': {'fullName': 'Abebe Bikila'},
      });

      expect(installment.id, 'occ1');
      expect(installment.dueDate, '2026-01-01');
      expect(installment.amountMinor, BigInt.from(5000));
      expect(installment.memberName, 'Abebe Bikila');
      expect(installment.isOpen, isTrue);
    });

    test('treats only OPEN and PARTIALLY_PAID as allocatable', () {
      expect(
        OpenInstallment.fromJson({'id': 'a', 'status': 'PARTIALLY_PAID'}).isOpen,
        isTrue,
      );
      expect(OpenInstallment.fromJson({'id': 'b', 'status': 'PAID'}).isOpen, isFalse);
      expect(OpenInstallment.fromJson({'id': 'c'}).isOpen, isFalse);
    });
  });
}
