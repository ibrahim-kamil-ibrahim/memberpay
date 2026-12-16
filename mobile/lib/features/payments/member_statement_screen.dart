import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../members/members_cubit.dart';
import 'models/payment_models.dart';
import 'payments_repository.dart';

/// Chronological running-balance statement for a single member, plus an
/// "Apply Credit" action.
class MemberStatementScreen extends StatefulWidget {
  final String memberId;
  const MemberStatementScreen({super.key, required this.memberId});

  @override
  State<MemberStatementScreen> createState() => _MemberStatementScreenState();
}

class _MemberStatementScreenState extends State<MemberStatementScreen> {
  bool _loading = true;
  bool _applying = false;
  String? _error;
  String? _from;
  String? _to;

  Map<String, dynamic> _statement = {};
  Map<String, dynamic>? _member;
  List<Map<String, dynamic>> _entries = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_from != null && _to != null && _from!.compareTo(_to!) > 0) {
      final tmp = _from;
      _from = _to;
      _to = tmp;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait<Map<String, dynamic>>([
        sl<MembersRepository>().getMemberStatement(widget.memberId, from: _from, to: _to),
        sl<MembersRepository>().getMember(widget.memberId),
      ]);
      if (!mounted) return;
      setState(() {
        _statement = results[0];
        _member = results[1];
        _entries = (results[0]['entries'] as List? ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  BigInt get _creditMinor =>
      BigInt.tryParse((_member?['creditMinor'] ?? '0').toString()) ?? BigInt.zero;

  Map<String, dynamic> get _summary =>
      Map<String, dynamic>.from(_statement['summary'] as Map? ?? const {});

  String _minor(dynamic value) => MoneyFormat.formatMinor(value);

  String _fmtDate(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<void> _pickDate({required bool isFrom}) async {
    final current = DateTime.tryParse((isFrom ? _from : _to) ?? '');
    final picked = await showDatePicker(
      context: context,
      initialDate: current ?? DateTime.now(),
      firstDate: DateTime(2015, 1, 1),
      lastDate: DateTime(DateTime.now().year + 1, 12, 31),
    );
    if (picked == null || !mounted) return;
    setState(() {
      if (isFrom) {
        _from = _fmtDate(picked);
      } else {
        _to = _fmtDate(picked);
      }
    });
    await _load();
  }

  Future<void> _clearDates() async {
    setState(() {
      _from = null;
      _to = null;
    });
    await _load();
  }

  Future<void> _applyCredit() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(AppStrings.of(ctx.watch<LocaleCubit>().state).applyCredit),
        content: Text(
          '${AppStrings.of(ctx.watch<LocaleCubit>().state).creditBalance}: ${_minor(_creditMinor)}',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(AppStrings.of(ctx.watch<LocaleCubit>().state).cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(AppStrings.of(ctx.watch<LocaleCubit>().state).applyCredit),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _applying = true);
    ApplyCreditResult? result;
    try {
      result = ApplyCreditResult.fromJson(await sl<PaymentsRepository>().applyMemberCredit(widget.memberId));
    } on ApiException catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.message), backgroundColor: AppColors.danger),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger),
        );
      }
    } finally {
      if (mounted) setState(() => _applying = false);
    }
    if (result == null || !mounted) return;

    await _showApplyResult(result);
    if (mounted) await _load();
  }

  Future<void> _showApplyResult(ApplyCreditResult result) async {
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) {
        final dlg = AppStrings.of(ctx.watch<LocaleCubit>().state);
        return AlertDialog(
          title: Text(dlg.applyCredit),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _resultRow(dlg.appliedToInstallments, _minor(result.appliedMinor)),
              _resultRow(dlg.stayedAsCredit, _minor(result.stayedAsCreditMinor)),
              _resultRow(dlg.openCharges, '${result.occurrenceCount}'),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: Text(dlg.done),
            ),
          ],
        );
      },
    );
  }

  Widget _resultRow(String label, String value) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Flexible(child: Text(label, style: AppTypography.supporting)),
          const SizedBox(width: AppSpacing.sm),
          Text(value, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: AppColors.textPrimary)),
        ],
      ),
    );
  }

  // ---- entry presentation ------------------------------------------------

  IconData _iconFor(String type) {
    switch (type) {
      case 'CHARGE':
        return Icons.receipt_long;
      case 'PENALTY':
        return Icons.warning_amber;
      case 'WAIVER':
      case 'WRITE_OFF':
        return Icons.check_circle_outline;
      case 'PAYMENT':
        return Icons.payments;
      case 'CREDIT_RECEIVED':
      case 'CREDIT_ALLOCATED':
      case 'CREDIT_APPLIED':
      case 'CREDIT_REFUNDED':
        return Icons.savings_outlined;
      case 'PAYMENT_REVERSED':
        return Icons.undo;
      case 'OPENING':
        return Icons.history;
      default:
        return Icons.receipt_long_outlined;
    }
  }

  Color _colorFor(String type) {
    switch (type) {
      case 'CHARGE':
        return AppColors.primaryBlue;
      case 'PENALTY':
      case 'PAYMENT_REVERSED':
        return AppColors.warning;
      case 'WAIVER':
      case 'WRITE_OFF':
      case 'PAYMENT':
        return AppColors.success;
      case 'CREDIT_RECEIVED':
      case 'CREDIT_ALLOCATED':
      case 'CREDIT_APPLIED':
      case 'CREDIT_REFUNDED':
        return AppColors.info;
      default:
        return AppColors.textSecondary;
    }
  }

  String _labelFor(String type, AppStrings s) {
    switch (type) {
      case 'CHARGE':
        return s.installmentDue;
      case 'PENALTY':
        return s.penaltyCharged;
      case 'WAIVER':
        return s.penaltyWaived;
      case 'PAYMENT':
        return s.paymentReceived;
      case 'CREDIT_RECEIVED':
        return s.creditReceived;
      case 'CREDIT_ALLOCATED':
      case 'CREDIT_APPLIED':
        return s.creditApplied;
      case 'CREDIT_REFUNDED':
        return s.creditRefunded;
      case 'PAYMENT_REVERSED':
        return s.paymentReversedEntry;
      case 'OPENING':
        return s.openingBalance;
      default:
        // WRITE_OFF (and any future type) has no dedicated string.
        return type;
    }
  }

  Widget _entryTile(Map<String, dynamic> e, AppStrings s) {
    final type = (e['type'] ?? '').toString();
    final color = _colorFor(type);
    final delta = BigInt.tryParse((e['deltaMinor'] ?? '0').toString()) ?? BigInt.zero;
    final balance = BigInt.tryParse((e['balanceAfterMinor'] ?? '0').toString()) ?? BigInt.zero;
    final date = (e['date'] ?? '').toString();
    final description = (e['description'] ?? '').toString();
    final receipt = (e['receiptNumber'] ?? '').toString();
    final note = (e['note'] ?? '').toString();
    final extras = [
      if (receipt.isNotEmpty) receipt,
      if (note.isNotEmpty) note,
    ].join(' • ');

    final deltaColor = delta > BigInt.zero
        ? AppColors.danger
        : delta < BigInt.zero
            ? AppColors.success
            : AppColors.textMuted;
    final deltaText = delta > BigInt.zero
        ? '+${_minor(delta)}'
        : _minor(delta);

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.compact),
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
        leading: Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Icon(_iconFor(type), color: color, size: 22),
        ),
        title: Text(_labelFor(type, s), style: AppTypography.cardHeading),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              description.isEmpty ? date : '$date • $description',
              style: AppTypography.supporting,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            if (extras.isNotEmpty)
              Text(
                extras,
                style: const TextStyle(fontSize: 11, color: AppColors.textMuted, height: 1.3),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
          ],
        ),
        trailing: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text(
              deltaText,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: deltaColor),
            ),
            const SizedBox(height: 2),
            Text(
              _minor(balance),
              style: const TextStyle(fontSize: 11, color: AppColors.textMuted),
            ),
          ],
        ),
      ),
    );
  }

  // ---- summary -----------------------------------------------------------

  Widget _summaryTile(String label, String value) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.sm),
      decoration: BoxDecoration(
        color: AppColors.secondarySurface,
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(label, style: AppTypography.supporting, maxLines: 1, overflow: TextOverflow.ellipsis),
          const SizedBox(height: 2),
          Text(
            value,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: AppColors.textPrimary),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  Widget _summaryRow(Widget a, Widget b) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Row(
        children: [
          Expanded(child: a),
          const SizedBox(width: AppSpacing.sm),
          Expanded(child: b),
        ],
      ),
    );
  }

  Widget _summaryCard(AppStrings s) {
    final summary = _summary;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(s.openingBalance, style: AppTypography.supporting),
                    const SizedBox(height: 2),
                    Text(
                      _minor(summary['openingBalanceMinor']),
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: AppColors.textPrimary),
                    ),
                  ],
                ),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(s.closingBalance, style: AppTypography.supporting),
                    const SizedBox(height: 2),
                    Text(
                      _minor(summary['closingBalanceMinor']),
                      style: const TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.w700,
                        color: AppColors.primaryNavy,
                      ),
                    ),
                  ],
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            const Divider(),
            const SizedBox(height: AppSpacing.sm),
            _summaryRow(
              _summaryTile(s.installmentDue, _minor(summary['chargesMinor'])),
              _summaryTile(s.penaltyCharged, _minor(summary['penaltiesMinor'])),
            ),
            _summaryRow(
              _summaryTile(s.penaltyWaived, _minor(summary['waivedMinor'])),
              _summaryTile(s.paymentReceived, _minor(summary['paymentsMinor'])),
            ),
            _summaryRow(
              _summaryTile(s.paymentReversedEntry, _minor(summary['reversedMinor'])),
              _summaryTile(s.creditReceived, _minor(summary['creditReceivedMinor'])),
            ),
            _summaryRow(
              _summaryTile(s.creditApplied, _minor(summary['creditAllocatedMinor'])),
              _summaryTile(s.creditRefunded, _minor(summary['creditRefundedMinor'])),
            ),
          ],
        ),
      ),
    );
  }

  // ---- filters -----------------------------------------------------------

  Widget _dateChip(String label, {required bool isFrom}) {
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadius.md),
      onTap: () => _pickDate(isFrom: isFrom),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 10),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: AppColors.border),
        ),
        child: Row(
          children: [
            const Icon(Icons.calendar_month, size: 16, color: AppColors.textSecondary),
            const SizedBox(width: AppSpacing.xs),
            Expanded(
              child: Text(
                label,
                style: AppTypography.supporting,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _filterRow(AppStrings s) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.xs),
      child: Row(
        children: [
          Expanded(child: _dateChip(_from ?? s.filterAll, isFrom: true)),
          const SizedBox(width: AppSpacing.sm),
          Expanded(child: _dateChip(_to ?? s.filterAll, isFrom: false)),
          if (_from != null || _to != null) ...[
            const SizedBox(width: AppSpacing.xs),
            IconButton(
              visualDensity: VisualDensity.compact,
              tooltip: s.cancel,
              icon: const Icon(Icons.close, size: 20, color: AppColors.textSecondary),
              onPressed: _clearDates,
            ),
          ],
        ],
      ),
    );
  }

  // ---- apply credit ------------------------------------------------------

  Widget _creditSection(AppStrings s) {
    if (_member == null) return const SizedBox.shrink();
    if (_creditMinor <= BigInt.zero) {
      return Padding(
        padding: const EdgeInsets.only(top: AppSpacing.sm, bottom: AppSpacing.xs),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.savings_outlined, size: 16, color: AppColors.textMuted),
            const SizedBox(width: AppSpacing.xs),
            Text(s.noCreditToApply, style: AppTypography.supporting),
          ],
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.sm, bottom: AppSpacing.xs),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            '${s.creditBalance}: ${_minor(_creditMinor)}',
            style: AppTypography.supporting,
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: AppSpacing.sm),
          FilledButton.icon(
            onPressed: _applying ? null : _applyCredit,
            icon: _applying
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : const Icon(Icons.savings_outlined),
            label: Text(s.applyCredit),
          ),
        ],
      ),
    );
  }

  // ---- scroll content ----------------------------------------------------

  List<Widget> _scrollChildren(AppStrings s) {
    final children = <Widget>[
      _summaryCard(s),
      const SizedBox(height: AppSpacing.md),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xs),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(s.statementEntries, style: AppTypography.supporting),
            Text(s.runningBalance, style: AppTypography.supporting),
          ],
        ),
      ),
      const SizedBox(height: AppSpacing.xs),
    ];

    if (_entries.isEmpty) {
      children.add(
        Padding(
          padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.receipt_long_outlined, color: AppColors.textMuted, size: 20),
              const SizedBox(width: AppSpacing.sm),
              Text(s.noData, style: AppTypography.supporting),
            ],
          ),
        ),
      );
    } else {
      children.addAll(_entries.map((e) => _entryTile(e, s)));
    }

    children.add(const SizedBox(height: AppSpacing.sm));
    children.add(_creditSection(s));
    children.add(const SizedBox(height: AppSpacing.xl));
    return children;
  }

  Widget _body(AppStrings s) {
    return Center(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
        child: Column(
          children: [
            _filterRow(s),
            Expanded(
              child: RefreshIndicator(
                onRefresh: _load,
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.xs, AppSpacing.lg, AppSpacing.lg),
                  children: _scrollChildren(s),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final member = _member;
    final memberLine = member == null
        ? null
        : '${(member['fullName'] ?? '').toString()} • ${(member['memberNumber'] ?? '').toString()}';

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(s.memberStatement),
            if (memberLine != null)
              Text(
                memberLine,
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w400, color: Colors.white70),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
          ],
        ),
      ),
      body: _loading
          ? const LoadingStateView()
          : _error != null
              ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
              : SafeArea(child: _body(s)),
    );
  }
}
