import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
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
  List<Map<String, dynamic>> _items = [];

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
      setState(() => _items = list);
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
  Future<void> _openDetail(Map<String, dynamic> p) async {
    final s = AppStrings.of(context.read<LocaleCubit>().state);
    final id = p['id'].toString();
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetCtx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        minChildSize: 0.4,
        builder: (sheetCtx, scrollCtrl) => FutureBuilder<Map<String, dynamic>>(
          future: sl<PaymentsRepository>().getPayment(id),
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
            final reversed = d['reversedAt'] != null;
            final allocations = (d['allocations'] as List? ?? [])
                .map((e) => Map<String, dynamic>.from(e as Map))
                .toList();
            return ListView(
              controller: scrollCtrl,
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.lg),
              children: [
                Text(d['memberName']?.toString() ?? '', style: AppTypography.cardHeading),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  '${d['methodCustom'] ?? d['method']} • ${d['paymentDate']} • ${d['receiptNumber'] ?? ''}',
                  style: AppTypography.supporting,
                ),
                const SizedBox(height: AppSpacing.sm),
                Row(
                  children: [
                    Chip(
                      label: Text(_typeLabel(d['type']?.toString(), s)),
                      backgroundColor: _typeColor(d['type']?.toString()).withValues(alpha: 0.12),
                      labelStyle: TextStyle(color: _typeColor(d['type']?.toString()), fontWeight: FontWeight.w600, fontSize: 12),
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
                  MoneyFormat.formatMinor(d['amountMinor'] ?? '0'),
                  style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: AppColors.primaryNavy),
                ),
                if (d['transactionReference'] != null) ...[
                  const SizedBox(height: AppSpacing.xs),
                  Text('${s.transactionReference}: ${d['transactionReference']}', style: AppTypography.supporting),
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
                      '${s.reversed}: ${d['reversalReason'] ?? ''}',
                      style: const TextStyle(color: AppColors.danger, fontSize: 13),
                    ),
                  ),
                ],
                if (d['notes'] != null && d['notes'].toString().isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Text('${s.notes}: ${d['notes']}', style: AppTypography.supporting),
                ],
                if (allocations.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.lg),
                  Text(s.selectInstallments, style: AppTypography.cardHeading),
                  const SizedBox(height: AppSpacing.xs),
                  ...allocations.map((a) {
                    final principal = BigInt.tryParse(a['principalMinor']?.toString() ?? '0') ?? BigInt.zero;
                    final penalty = BigInt.tryParse(a['penaltyMinor']?.toString() ?? '0') ?? BigInt.zero;
                    return ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.receipt_long_outlined, size: 20, color: AppColors.textSecondary),
                      title: Text(MoneyFormat.formatMinor(a['amountMinor'] ?? '0')),
                      subtitle: Text(
                        '${s.installmentDue} ${MoneyFormat.formatMinor(principal)} + ${s.penaltyCharged} ${MoneyFormat.formatMinor(penalty)}',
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
                        await _reverseFlow(d, s);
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
  Future<void> _reverseFlow(Map<String, dynamic> payment, AppStrings s) async {
    final reasonCtrl = TextEditingController();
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
              controller: reasonCtrl,
              maxLines: 2,
              decoration: InputDecoration(labelText: s.reversalReason),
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
    final reason = reasonCtrl.text.trim();
    if (reason.length < 2) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(s.requiredField), backgroundColor: AppColors.danger),
        );
      }
      return;
    }
    try {
      await sl<PaymentsRepository>().reversePayment(payment['id'].toString(), reason: reason);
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
    } finally {
      reasonCtrl.dispose();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final q = _searchCtrl.text.trim().toLowerCase();
    final filtered = _items.where((p) {
      if (_methodFilter != 'ALL' && (p['method'] ?? '').toString() != _methodFilter) return false;
      if (_typeFilter != 'ALL') {
        final t = (p['type'] ?? '').toString();
        if (_typeFilter == 'LEGACY' ? t.isNotEmpty : t != _typeFilter) return false;
      }
      if (_reversedFilter == 'ACTIVE' && p['reversedAt'] != null) return false;
      if (_reversedFilter == 'REVERSED' && p['reversedAt'] == null) return false;
      if (q.isEmpty) return true;
      final name = (p['memberName'] ?? '').toString().toLowerCase();
      final rcp = (p['receiptNumber'] ?? '').toString().toLowerCase();
      return name.contains(q) || rcp.contains(q);
    }).toList();

    final totalMinor = filtered.fold<BigInt>(
      BigInt.zero,
      (sum, p) => sum + (BigInt.tryParse((p['amountMinor'] ?? '0').toString()) ?? BigInt.zero),
    );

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
                                            color: (p['reversedAt'] != null
                                                    ? AppColors.danger
                                                    : AppColors.success)
                                                .withValues(alpha: 0.10),
                                            borderRadius: BorderRadius.circular(12),
                                          ),
                                          child: Icon(
                                            p['reversedAt'] != null
                                                ? Icons.undo
                                                : Icons.check_circle_outline,
                                            color: p['reversedAt'] != null
                                                ? AppColors.danger
                                                : AppColors.success,
                                          ),
                                        ),
                                        title: Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                (p['memberName'] ?? p['receiptNumber'] ?? 'Payment').toString(),
                                                style: AppTypography.cardHeading,
                                                overflow: TextOverflow.ellipsis,
                                              ),
                                            ),
                                            if (p['type'] != null) ...[
                                              const SizedBox(width: AppSpacing.xs),
                                              Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                                decoration: BoxDecoration(
                                                  color: _typeColor(p['type']?.toString()).withValues(alpha: 0.12),
                                                  borderRadius: BorderRadius.circular(6),
                                                ),
                                                child: Text(
                                                  _typeLabel(p['type']?.toString(), s),
                                                  style: TextStyle(
                                                    fontSize: 10,
                                                    fontWeight: FontWeight.w700,
                                                    color: _typeColor(p['type']?.toString()),
                                                  ),
                                                ),
                                              ),
                                            ],
                                            if (p['reversedAt'] != null) ...[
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
                                          '${p['methodCustom'] ?? p['method']} • ${p['paymentDate']} • ${p['receiptNumber'] ?? ''}',
                                          style: AppTypography.supporting,
                                        ),
                                        trailing: Text(
                                          MoneyFormat.formatMinor(p['amountMinor'] ?? 0),
                                          style: TextStyle(
                                            fontSize: 15,
                                            fontWeight: FontWeight.w700,
                                            color: p['reversedAt'] != null
                                                ? AppColors.textSecondary
                                                : AppColors.success,
                                            decoration: p['reversedAt'] != null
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
