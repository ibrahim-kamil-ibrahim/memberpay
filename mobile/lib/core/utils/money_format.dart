import 'package:intl/intl.dart';

class MoneyFormat {
  static final NumberFormat _comma = NumberFormat('#,##0', 'en_US');

  /// Formats integer minor units (1/100 Birr) into e.g. "1,250.00 Birr" without floating point.
  static String formatMinor(dynamic minorValue, {String symbol = 'Birr'}) {
    final BigInt minor = _parseBigInt(minorValue);
    final bool neg = minor < BigInt.zero;
    final BigInt abs = neg ? -minor : minor;
    final BigInt whole = abs ~/ BigInt.from(100);
    final int frac = (abs % BigInt.from(100)).toInt();
    final String wholeStr = _comma.format(whole.toInt());
    final String fracStr = frac.toString().padLeft(2, '0');
    return '${neg ? '-' : ''}$wholeStr.$fracStr $symbol';
  }

  /// Parses user decimal input (e.g. "125.50") into minor units string ("12550").
  static String? toMinorString(String input) {
    final trimmed = input.trim().replaceAll(',', '');
    if (trimmed.isEmpty) return null;
    final match = RegExp(r'^(\d+)(?:\.(\d{1,2}))?$').firstMatch(trimmed);
    if (match == null) return null;
    final whole = BigInt.parse(match.group(1)!);
    final fracRaw = (match.group(2) ?? '').padRight(2, '0');
    final frac = BigInt.parse(fracRaw);
    return (whole * BigInt.from(100) + frac).toString();
  }

  static BigInt _parseBigInt(dynamic value) {
    if (value == null) return BigInt.zero;
    if (value is BigInt) return value;
    if (value is int) return BigInt.from(value);
    return BigInt.tryParse(value.toString()) ?? BigInt.zero;
  }
}

