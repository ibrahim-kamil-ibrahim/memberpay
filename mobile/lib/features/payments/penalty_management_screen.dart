import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import 'payments_repository.dart';

class PenaltyManagementScreen extends StatefulWidget {
  const PenaltyManagementScreen({super.key});

  @override
  State<PenaltyManagementScreen> createState() => _PenaltyManagementScreenState();
}

class _PenaltyManagementScreenState extends State<PenaltyManagementScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _penalties = [];
  List<Map<String, dynamic>> _rules = [];

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 2, vsync: this);
    _load();
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final repo = sl<PaymentsRepository>();
      final res = await Future.wait([repo.listPenalties(), repo.listPenaltyRules()]);
      setState(() {
        _penalties = res[0];
        _rules = res[1];
      });
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _waiveDialog(Map<String, dynamic> penalty) async {
    final reasonCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Waive Penalty', style: AppTypography.sectionHeading),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${penalty['memberName'] ?? 'Member'} • ${MoneyFormat.formatMinor(penalty['amountMinor'] ?? 0)}',
              style: AppTypography.cardHeading,
            ),
            const SizedBox(height: AppSpacing.compact),
            TextField(
              controller: reasonCtrl,
              maxLines: 2,
              decoration: const InputDecoration(labelText: 'Reason for waiver (required)'),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            onPressed: () {
              if (reasonCtrl.text.trim().length < 2) return;
              Navigator.pop(ctx, true);
            },
            child: const Text('Waive All'),
          ),
        ],
      ),
    );
    if (ok == true) {
      try {
        await sl<PaymentsRepository>().waivePenalty(
          penalty['id'].toString(),
          waiveAll: true,
          reason: reasonCtrl.text.trim(),
        );
        _load();
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
        }
      }
    }
  }

  /// Opens the rule editor (create) and refreshes the list on any change.
  Future<void> _openRuleEditor({String? ruleId}) async {
    final changed = await context.push<bool>(
      ruleId == null ? '/payments/rules' : '/payments/rules?ruleId=$ruleId',
    );
    if (changed == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    return Scaffold(
      appBar: AppBar(
        title: Text(s.penaltyManagement),
        bottom: TabBar(
          controller: _tabs,
          labelColor: Colors.white,
          unselectedLabelColor: Colors.white70,
          indicatorColor: AppColors.secondaryBlue,
          tabs: [Tab(text: s.penalties), Tab(text: s.penaltyRules)],
        ),
        actions: [
          IconButton(
            tooltip: s.newRule,
            icon: const Icon(Icons.add_circle_outline),
            onPressed: _openRuleEditor,
          ),
        ],
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: _loading
              ? const LoadingStateView()
              : _error != null
                  ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
                  : TabBarView(
                      controller: _tabs,
                      children: [
                        _penalties.isEmpty
                            ? EmptyStateView(icon: Icons.gavel_outlined, title: s.noData)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  padding: const EdgeInsets.all(AppSpacing.lg),
                                  itemCount: _penalties.length,
                                  itemBuilder: (context, idx) {
                                    final p = _penalties[idx];
                                    final status = (p['status'] ?? '').toString();
                                    return Card(
                                      margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                                      child: Padding(
                                        padding: const EdgeInsets.all(AppSpacing.md),
                                        child: Row(
                                          children: [
                                            Expanded(
                                              child: Column(
                                                crossAxisAlignment: CrossAxisAlignment.start,
                                                children: [
                                                  Text((p['memberName'] ?? 'Member').toString(), style: AppTypography.cardHeading),
                                                  const SizedBox(height: 2),
                                                  Text('${p['penaltyDate']} • ${p['method']}', style: AppTypography.supporting),
                                                  const SizedBox(height: 6),
                                                  StatusBadge.fromStatus(status),
                                                ],
                                              ),
                                            ),
                                            Column(
                                              crossAxisAlignment: CrossAxisAlignment.end,
                                              children: [
                                                Text(
                                                  MoneyFormat.formatMinor(p['amountMinor'] ?? 0),
                                                  style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: AppColors.danger),
                                                ),
                                                if (status == 'APPLIED' || status == 'PARTIALLY_WAIVED')
                                                  TextButton(
                                                    onPressed: () => _waiveDialog(p),
                                                    child: const Text('Waive'),
                                                  ),
                                              ],
                                            ),
                                          ],
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ),
                        _rules.isEmpty
                            ? EmptyStateView(icon: Icons.rule_outlined, title: s.noRulesFound)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  padding: const EdgeInsets.all(AppSpacing.lg),
                                  itemCount: _rules.length,
                                  itemBuilder: (context, idx) {
                                    final r = _rules[idx];
                                    final archived = r['deletedAt'] != null;
                                    return Card(
                                      margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                                      child: ListTile(
                                        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
                                        onTap: () => _openRuleEditor(ruleId: r['id'].toString()),
                                        title: Row(
                                          children: [
                                            Expanded(
                                              child: Text(r['name'].toString(), style: AppTypography.cardHeading),
                                            ),
                                            if (archived) ...[
                                              const SizedBox(width: AppSpacing.xs),
                                              Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                                decoration: BoxDecoration(
                                                  color: AppColors.textSecondary.withValues(alpha: 0.12),
                                                  borderRadius: BorderRadius.circular(6),
                                                ),
                                                child: Text(
                                                  s.archived,
                                                  style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: AppColors.textSecondary),
                                                ),
                                              ),
                                            ],
                                          ],
                                        ),
                                        subtitle: Text(
                                          '${r['method']} • ${s.gracePeriodDays}: ${r['gracePeriodDays']} • v${r['version']}'
                                          '${(r['usageCount'] ?? 0) > 0 ? ' • ${s.timesUsed}: ${r['usageCount']}' : ''}',
                                          style: AppTypography.supporting,
                                        ),
                                        trailing: StatusBadge.fromStatus(
                                          archived ? 'INACTIVE' : (r['enabled'] == true) ? 'ACTIVE' : 'INACTIVE',
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ),
                      ],
                    ),
        ),
      ),
    );
  }
}
