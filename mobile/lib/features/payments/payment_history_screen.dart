import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import 'models/payment_models.dart';
import 'payments_repository.dart';

class PaymentHistoryScreen extends StatefulWidget {
  const PaymentHistoryScreen({super.key});

  @override
  State<PaymentHistoryScreen> createState() => _PaymentHistoryScreenState();
}

class _PaymentHistoryScreenState extends State<PaymentHistoryScreen> {
  final _searchCtrl = TextEditingController();
  String _methodFilter = 'ALL';
  String _typeFilter = 'ALL';
  String _reversedFilter = 'ALL'; // ALL | ACTIVE | REVERSED
  bool _loading = true;
  String? _error;
  List<PaymentRecord> _items = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await sl<PaymentsRepository>().listPayments();
      setState(() => _items = list.map(PaymentRecord.fromJson).toList());
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// Badge color for the server-computed payment type.
  Color _typeColor(String? type) => switch (type) {
        'ADVANCE' => AppColors.primaryBlue,
        'OVERPAYMENT' => AppColors.warning,
        'PARTIAL' => AppColors.warning,
        'CREDIT_APPLIED' => AppColors.textSecondary,
        'FULL' => AppColors.success,
        _ => AppColors.textSecondary,
      };

  String _typeLabel(String? type, AppStrings s) => type ?? 'LEGACY'; // legacy rows predate type tracking

  /// Full payment detail with allocations + reverse action.
  Future<void> _openDetail(PaymentRecord p) async {
    final s = AppStrings.of(context.read<LocaleCubit>().state);
    final id = p.id;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetCtx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        minChildSize: 0.4,
        builder: (sheetCtx, scrollCtrl) => FutureBuilder<PaymentDetail>(
          future: sl<PaymentsRepository>().getPayment(id).then(PaymentDetail.fromJson),
          builder: (context, snap) {
            if (snap.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snap.hasError) {
              return Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: ErrorStateView(
                  message: snap.error.toString(),
                  retryLabel: s.retry,
                  onRetry: () => setState(() {}),
                ),
              );
            }
            final d = snap.data!;
            final payment = d.payment;
            final reversed = payment.isReversed;
            final allocations = d.allocations;
            return ListView(
              controller: scrollCtrl,
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.lg),
              children: [
                Text(payment.displayName, style: AppTypography.cardHeading),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  '${payment.displayMethod} • ${payment.paymentDate ?? ''} • ${payment.receiptNumber ?? ''}',
                  style: AppTypography.supporting,
                ),
                const SizedBox(height: AppSpacing.sm),
                Row(
                  children: [
                    Chip(
                      label: Text(_typeLabel(payment.type, s)),
                      backgroundColor: _typeColor(payment.type).withValues(alpha: 0.12),
                      labelStyle: TextStyle(color: _typeColor(payment.type), fontWeight: FontWeight.w600, fontSize: 12),
                      side: BorderSide.none,
                    ),
                    if (reversed) ...[
                      const SizedBox(width: AppSpacing.sm),
                      Chip(
                        label: Text(s.reversed),
                        backgroundColor: AppColors.danger.withValues(alpha: 0.12),
                        labelStyle: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w600, fontSize: 12),
                        side: BorderSide.none,
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  MoneyFormat.formatMinor(payment.amountMinor),
                  style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: AppColors.primaryNavy),
                ),
                if (payment.transactionReference != null) ...[
                  const SizedBox(height: AppSpacing.xs),
                  Text('${s.transactionReference}: ${payment.transactionReference}', style: AppTypography.supporting),
                ],
                if (reversed) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Container(
                    padding: const EdgeInsets.all(AppSpacing.sm),
                    decoration: BoxDecoration(
                      color: AppColors.danger.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Text(
                      '${s.reversed}: ${payment.reversalReason ?? ''}',
                      style: const TextStyle(color: AppColors.danger, fontSize: 13),
                    ),
                  ),
                ],
                if (payment.notes != null && payment.notes!.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Text('${s.notes}: ${payment.notes}', style: AppTypography.supporting),
                ],
                if (allocations.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.lg),
                  Text(s.selectInstallments, style: AppTypography.cardHeading),
                  const SizedBox(height: AppSpacing.xs),
                  ...allocations.map((a) {
                    return ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.receipt_long_outlined, size: 20, color: AppColors.textSecondary),
                      title: Text(MoneyFormat.formatMinor(a.amountMinor)),
                      subtitle: Text(
                        '${s.installmentDue} ${MoneyFormat.formatMinor(a.principalMinor)} + ${s.penaltyCharged} ${MoneyFormat.formatMinor(a.penaltyMinor)}',
                        style: AppTypography.supporting,
                      ),
                    );
                  }),
                ],
                if (!reversed) ...[
                  const SizedBox(height: AppSpacing.lg),
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton.icon(
                      icon: const Icon(Icons.undo, size: 18),
                      label: Text(s.reversePayment),
                      style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
                      onPressed: () async {
                        Navigator.pop(sheetCtx);
                        await _reverseFlow(payment, s);
                      },
                    ),
                  ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }

  /// Reason dialog → reverse API → refresh list.
  Future<void> _reverseFlow(PaymentRecord payment, AppStrings s) async {
    var reason = '';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dlgCtx) => AlertDialog(
        title: Text(s.reversePayment),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.reverseWarning, style: AppTypography.supporting),
            const SizedBox(height: AppSpacing.md),
            TextField(
              maxLines: 2,
              decoration: InputDecoration(labelText: s.reversalReason),
              onChanged: (v) => reason = v,
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dlgCtx, false), child: Text(s.cancel)),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dlgCtx, true),
            child: Text(s.reversePayment),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    final trimmed = reason.trim();
    if (trimmed.length < 2) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(s.requiredField), backgroundColor: AppColors.danger),
        );
      }
      return;
    }
    try {
      await sl<PaymentsRepository>().reversePayment(payment.id, reason: trimmed);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(s.reversed), backgroundColor: AppColors.success),
        );
        await _load();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final q = _searchCtrl.text.trim().toLowerCase();
    final filtered = _items.where((p) {
      if (_methodFilter != 'ALL' && (p.method ?? '') != _methodFilter) return false;
      if (_typeFilter != 'ALL') {
        final t = p.type ?? '';
        if (_typeFilter == 'LEGACY' ? t.isNotEmpty : t != _typeFilter) return false;
      }
      if (_reversedFilter == 'ACTIVE' && p.isReversed) return false;
      if (_reversedFilter == 'REVERSED' && !p.isReversed) return false;
      if (q.isEmpty) return true;
      final name = (p.memberName ?? '').toLowerCase();
      final rcp = (p.receiptNumber ?? '').toLowerCase();
      return name.contains(q) || rcp.contains(q);
    }).toList();

    final totalMinor = filtered.fold<BigInt>(BigInt.zero, (sum, p) => sum + p.amountMinor);

    return Scaffold(
      appBar: AppBar(title: Text(s.paymentHistory)),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                child: Column(
                  children: [
                    Card(
                      color: AppColors.primaryNavy,
                      child: Padding(
                        padding: const EdgeInsets.all(AppSpacing.md),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('${filtered.length} Transactions', style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 12)),
                                const SizedBox(height: 2),
                                Text(MoneyFormat.formatMinor(totalMinor), style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w700)),
                              ],
                            ),
                            const Icon(Icons.receipt_long_rounded, color: Colors.white70, size: 28),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.compact),
                    TextField(
                      controller: _searchCtrl,
                      decoration: const InputDecoration(
                        hintText: 'Search by member or receipt number',
                        prefixIcon: Icon(Icons.search_rounded),
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                  ],
                ),
              ),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.xs),
                child: Row(
                  children: ['ALL', 'CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'OTHER'].map((m) {
                    return Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: FilterChip(
                        label: Text(m.replaceAll('_', ' ')),
                        selected: _methodFilter == m,
                        onSelected: (_) => setState(() => _methodFilter = m),
                      ),
                    );
                  }).toList(),
                ),
              ),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                child: Row(
                  children: [
                    ...['FULL', 'PARTIAL', 'ADVANCE', 'OVERPAYMENT', 'LEGACY'].map((t) {
                      return Padding(
                        padding: const EdgeInsets.only(right: AppSpacing.sm),
                        child: FilterChip(
                          label: Text(t),
                          selected: _typeFilter == t,
                          onSelected: (_) => setState(() => _typeFilter = _typeFilter == t ? 'ALL' : t),
                        ),
                      );
                    }),
                    const SizedBox(width: AppSpacing.md),
                    ...['ACTIVE', 'REVERSED'].map((r) {
                      return Padding(
                        padding: const EdgeInsets.only(right: AppSpacing.sm),
                        child: FilterChip(
                          label: Text(r == 'REVERSED' ? s.reversed : s.filterAll),
                          selected: _reversedFilter == r,
                          onSelected: (_) =>
                              setState(() => _reversedFilter = _reversedFilter == r ? 'ALL' : r),
                        ),
                      );
                    }),
                  ],
                ),
              ),
              Expanded(
                child: _loading
                    ? const LoadingStateView()
                    : _error != null
                        ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
                        : filtered.isEmpty
                            ? EmptyStateView(icon: Icons.receipt_long_outlined, title: s.noPaymentsFound)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  padding: const EdgeInsets.all(AppSpacing.lg),
                                  itemCount: filtered.length,
                                  itemBuilder: (context, idx) {
                                    final p = filtered[idx];
                                    return Card(
                                      margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                                      child: ListTile(
                                        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
                                        onTap: () => _openDetail(p),
                                        leading: Container(
                                          width: 44,
                                          height: 44,
                                          decoration: BoxDecoration(
                                            color: (p.isReversed
                                                    ? AppColors.danger
                                                    : AppColors.success)
                                                .withValues(alpha: 0.10),
                                            borderRadius: BorderRadius.circular(12),
                                          ),
                                          child: Icon(
                                            p.isReversed
                                                ? Icons.undo
                                                : Icons.check_circle_outline,
                                            color: p.isReversed
                                                ? AppColors.danger
                                                : AppColors.success,
                                          ),
                                        ),
                                        title: Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                p.displayName,
                                                style: AppTypography.cardHeading,
                                                overflow: TextOverflow.ellipsis,
                                              ),
                                            ),
                                            if (p.type != null) ...[
                                              const SizedBox(width: AppSpacing.xs),
                                              Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                                decoration: BoxDecoration(
                                                  color: _typeColor(p.type).withValues(alpha: 0.12),
                                                  borderRadius: BorderRadius.circular(6),
                                                ),
                                                child: Text(
                                                  _typeLabel(p.type, s),
                                                  style: TextStyle(
                                                    fontSize: 10,
                                                    fontWeight: FontWeight.w700,
                                                    color: _typeColor(p.type),
                                                  ),
                                                ),
                                              ),
                                            ],
                                            if (p.isReversed) ...[
                                              const SizedBox(width: AppSpacing.xs),
                                              Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                                decoration: BoxDecoration(
                                                  color: AppColors.danger.withValues(alpha: 0.12),
                                                  borderRadius: BorderRadius.circular(6),
                                                ),
                                                child: Text(
                                                  s.reversed,
                                                  style: const TextStyle(
                                                    fontSize: 10,
                                                    fontWeight: FontWeight.w700,
                                                    color: AppColors.danger,
                                                  ),
                                                ),
                                              ),
                                            ],
                                          ],
                                        ),
                                        subtitle: Text(
                                          '${p.displayMethod} • ${p.paymentDate ?? ''} • ${p.receiptNumber ?? ''}',
                                          style: AppTypography.supporting,
                                        ),
                                        trailing: Text(
                                          MoneyFormat.formatMinor(p.amountMinor),
                                          style: TextStyle(
                                            fontSize: 15,
                                            fontWeight: FontWeight.w700,
                                            color: p.isReversed
                                                ? AppColors.textSecondary
                                                : AppColors.success,
                                            decoration: p.isReversed
                                                ? TextDecoration.lineThrough
                                                : null,
                                          ),
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
