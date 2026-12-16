/// Typed models for the PAYMENTS feature.
///
/// The API returns JSON objects; these classes give the payment screens a
/// stable, null-safe shape instead of raw `Map<String, dynamic>` lookups.
/// Money stays in integer minor units (1/100 Birr) — parsed to [BigInt],
/// never to double.
library;

BigInt _minor(dynamic value) {
  if (value == null) return BigInt.zero;
  if (value is BigInt) return value;
  if (value is int) return BigInt.from(value);
  return BigInt.tryParse(value.toString()) ?? BigInt.zero;
}

String? _text(dynamic value) {
  if (value == null) return null;
  final s = value.toString();
  return s.isEmpty ? null : s;
}

/// One payment row (list view or detail header).
class PaymentRecord {
  final String id;
  final String? memberId;
  final String? memberName;
  final String? receiptNumber;
  final BigInt amountMinor;
  final String? method;
  final String? methodCustom;
  final String? paymentDate;
  final String? type;
  final String? reversedAt;
  final String? reversalReason;
  final String? notes;
  final String? transactionReference;

  const PaymentRecord({
    required this.id,
    this.memberId,
    this.memberName,
    this.receiptNumber,
    required this.amountMinor,
    this.method,
    this.methodCustom,
    this.paymentDate,
    this.type,
    this.reversedAt,
    this.reversalReason,
    this.notes,
    this.transactionReference,
  });

  factory PaymentRecord.fromJson(Map<String, dynamic> json) {
    return PaymentRecord(
      id: (json['id'] ?? '').toString(),
      memberId: _text(json['memberId']),
      memberName: _text(json['memberName']),
      receiptNumber: _text(json['receiptNumber']),
      amountMinor: _minor(json['amountMinor']),
      method: _text(json['method']),
      methodCustom: _text(json['methodCustom']),
      paymentDate: _text(json['paymentDate']),
      type: _text(json['type']),
      reversedAt: _text(json['reversedAt']),
      reversalReason: _text(json['reversalReason']),
      notes: _text(json['notes']),
      transactionReference: _text(json['transactionReference']),
    );
  }

  bool get isReversed => reversedAt != null;

  /// The label shown for the method: the custom name wins when present.
  String get displayMethod =>
      (methodCustom != null && methodCustom!.isNotEmpty) ? methodCustom! : (method ?? '');

  /// The row title: member name, falling back to the receipt number.
  String get displayName {
    if (memberName != null && memberName!.isNotEmpty) return memberName!;
    if (receiptNumber != null && receiptNumber!.isNotEmpty) return receiptNumber!;
    return 'Payment';
  }

  /// Server-computed type; legacy rows predate type tracking.
  String get typeLabel => type ?? 'LEGACY';
}

/// One installment allocation of a payment.
class PaymentAllocation {
  final String? occurrenceId;
  final BigInt amountMinor;
  final BigInt principalMinor;
  final BigInt penaltyMinor;

  const PaymentAllocation({
    this.occurrenceId,
    required this.amountMinor,
    required this.principalMinor,
    required this.penaltyMinor,
  });

  factory PaymentAllocation.fromJson(Map<String, dynamic> json) {
    return PaymentAllocation(
      occurrenceId: _text(json['occurrenceId']),
      amountMinor: _minor(json['amountMinor']),
      principalMinor: _minor(json['principalMinor']),
      penaltyMinor: _minor(json['penaltyMinor']),
    );
  }
}

/// Full payment detail: header plus allocations.
class PaymentDetail {
  final PaymentRecord payment;
  final List<PaymentAllocation> allocations;

  const PaymentDetail({required this.payment, required this.allocations});

  factory PaymentDetail.fromJson(Map<String, dynamic> json) {
    final rawAllocations = json['allocations'] as List? ?? const [];
    return PaymentDetail(
      payment: PaymentRecord.fromJson(json),
      allocations: rawAllocations
          .whereType<Map>()
          .map((e) => PaymentAllocation.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
    );
  }
}

/// Result of POST /payments (record a payment).
class RecordPaymentResult {
  final PaymentRecord? payment;
  final BigInt creditMinor;

  const RecordPaymentResult({this.payment, required this.creditMinor});

  factory RecordPaymentResult.fromJson(Map<String, dynamic> json) {
    final rawPayment = json['payment'];
    return RecordPaymentResult(
      payment: rawPayment is Map ? PaymentRecord.fromJson(Map<String, dynamic>.from(rawPayment)) : null,
      creditMinor: _minor(json['creditMinor']),
    );
  }
}

/// Result of POST /payments/apply-credit.
class ApplyCreditResult {
  final BigInt appliedMinor;
  final BigInt stayedAsCreditMinor;
  final int occurrenceCount;

  const ApplyCreditResult({
    required this.appliedMinor,
    required this.stayedAsCreditMinor,
    required this.occurrenceCount,
  });

  factory ApplyCreditResult.fromJson(Map<String, dynamic> json) {
    return ApplyCreditResult(
      appliedMinor: _minor(json['appliedMinor']),
      stayedAsCreditMinor: _minor(json['stayedAsCreditMinor']),
      occurrenceCount: (json['occurrenceCount'] as num?)?.toInt() ?? 0,
    );
  }
}

/// An open installment a manual payment can be allocated to.
class OpenInstallment {
  final String id;
  final String? dueDate;
  final BigInt amountMinor;
  final String? status;
  final String? memberName;

  const OpenInstallment({
    required this.id,
    this.dueDate,
    required this.amountMinor,
    this.status,
    this.memberName,
  });

  factory OpenInstallment.fromJson(Map<String, dynamic> json) {
    final member = json['member'];
    return OpenInstallment(
      id: (json['id'] ?? '').toString(),
      dueDate: _text(json['dueDate']),
      amountMinor: _minor(json['amountMinor']),
      status: _text(json['status']),
      memberName: member is Map ? _text(member['fullName']) : null,
    );
  }

  bool get isOpen => status == 'OPEN' || status == 'PARTIALLY_PAID';
}
