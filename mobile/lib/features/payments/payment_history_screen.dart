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

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final q = _searchCtrl.text.trim().toLowerCase();
    final filtered = _items.where((p) {
      if (_methodFilter != 'ALL' && (p['method'] ?? '').toString() != _methodFilter) return false;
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
                                        leading: Container(
                                          width: 44,
                                          height: 44,
                                          decoration: BoxDecoration(
                                            color: AppColors.success.withValues(alpha: 0.10),
                                            borderRadius: BorderRadius.circular(12),
                                          ),
                                          child: const Icon(Icons.check_circle_outline, color: AppColors.success),
                                        ),
                                        title: Text((p['memberName'] ?? p['receiptNumber'] ?? 'Payment').toString(), style: AppTypography.cardHeading),
                                        subtitle: Text('${p['method']} • ${p['paymentDate']} • ${p['receiptNumber'] ?? ''}', style: AppTypography.supporting),
                                        trailing: Text(
                                          MoneyFormat.formatMinor(p['amountMinor'] ?? 0),
                                          style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: AppColors.success),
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
