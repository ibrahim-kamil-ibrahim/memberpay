import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../auth/auth_cubit.dart';
import '../payments/payments_repository.dart';
import '../sms/sms_repository.dart';
import 'dashboard_cubit.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  @override
  void initState() {
    super.initState();
    context.read<DashboardCubit>().load();
  }

  String _greeting(AppStrings s) {
    final hour = DateTime.now().hour;
    if (hour < 12) return s.greetingMorning;
    if (hour < 17) return s.greetingAfternoon;
    return s.greetingEvening;
  }

  Future<void> _markDone(Map<String, dynamic> occ) async {
    try {
      await sl<PaymentsRepository>().recordPayment({
        'memberId': occ['memberId'],
        'scheduleId': occ['scheduleId'],
        'occurrenceId': occ['id'],
        'amountMinor': (occ['outstandingMinor'] ?? occ['amountMinor']).toString(),
        'method': 'CASH',
        'idempotencyKey': 'due-done-${occ['id']}-${occ['dueDate']}',
        'sendConfirmationSms': true,
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payment recorded'), backgroundColor: AppColors.success),
        );
        context.read<DashboardCubit>().load();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  Future<void> _markNotPaid(Map<String, dynamic> occ) async {
    try {
      await sl<PaymentsRepository>().markOccurrenceNotPaid(occ['id'].toString());
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Marked overdue — penalties & SMS reminders enabled'), backgroundColor: AppColors.warning),
        );
        context.read<DashboardCubit>().load();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  Future<void> _grantExtensionDialog(Map<String, dynamic> occ, AppStrings s) async {
    final dateCtrl = TextEditingController(
      text: DateTime.now().add(const Duration(days: 3)).toIso8601String().substring(0, 10),
    );
    final reasonCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.grantExtension, style: AppTypography.sectionHeading),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(controller: dateCtrl, decoration: const InputDecoration(labelText: 'Grace Until (YYYY-MM-DD)')),
            const SizedBox(height: AppSpacing.compact),
            TextField(controller: reasonCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Reason (required)')),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.cancel)),
          FilledButton(
            onPressed: () {
              if (reasonCtrl.text.trim().length < 2) return;
              Navigator.pop(ctx, true);
            },
            child: Text(s.save),
          ),
        ],
      ),
    );
    if (ok == true) {
      try {
        await sl<PaymentsRepository>().grantExtension(
          occ['id'].toString(),
          graceUntil: dateCtrl.text.trim(),
          reason: reasonCtrl.text.trim(),
        );
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Grace extension granted'), backgroundColor: AppColors.success),
          );
          context.read<DashboardCubit>().load();
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
        }
      }
    }
  }

  Future<void> _sendOverdueSmsNow(Map<String, dynamic> occ) async {
    try {
      final total = MoneyFormat.formatMinor(occ['outstandingMinor'] ?? occ['amountMinor'] ?? 0);
      await sl<SmsRepository>().sendManualSms({
        'memberIds': [occ['memberId']],
        'message': 'Reminder: ${occ['memberName'] ?? ''}, your overdue balance is $total. Please pay soon.',
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Reminder SMS queued'), backgroundColor: AppColors.success),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.watch<LocaleCubit>().state;
    final s = AppStrings.of(lang);
    final authState = context.watch<AuthCubit>().state;
    final adminName = authState is AuthAuthenticated ? authState.admin.fullName : 'Administrator';
    final todayLabel = DateFormat('EEE, MMM d, y').format(DateTime.now());
    final isTablet = ResponsiveLayout.isTablet(context);

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('${_greeting(s)}, $adminName', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
            Text(todayLabel, style: TextStyle(fontSize: 12, color: Colors.white.withValues(alpha: 0.72))),
          ],
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.bar_chart_rounded),
            tooltip: s.reports,
            onPressed: () => context.push('/reports'),
          ),
          IconButton(
            icon: const Icon(Icons.account_circle_outlined),
            tooltip: s.adminProfile,
            onPressed: () => context.push('/settings/profile'),
          ),
        ],
      ),
      body: BlocBuilder<DashboardCubit, DashboardState>(
        builder: (context, state) {
          if (state is DashboardLoading) return const LoadingStateView();
          if (state is DashboardError) {
            return ErrorStateView(
              message: state.message,
              retryLabel: s.retry,
              onRetry: () => context.read<DashboardCubit>().load(),
            );
          }

          final data = (state as DashboardLoaded).data;
          final members = Map<String, dynamic>.from((data['members'] as Map?) ?? {});
          final finances = Map<String, dynamic>.from((data['finances'] as Map?) ?? {});
          final overdueList = (data['overdue'] as List? ?? []);
          final todayDue = (data['dueTodayPrompts'] as List? ?? data['dueToday'] as List? ?? []);
          final recentPayments = (data['recentPayments'] as List? ?? []);

          return RefreshIndicator(
            onRefresh: () => context.read<DashboardCubit>().load(),
            child: Center(
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
                child: ListView(
                  padding: const EdgeInsets.all(AppSpacing.lg),
                  children: [
                    AppSectionHeader(title: s.financialOverview),
                    GridView.count(
                      crossAxisCount: isTablet ? 4 : 2,
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: AppSpacing.compact,
                      crossAxisSpacing: AppSpacing.compact,
                      childAspectRatio: isTablet ? 1.35 : 1.38,
                      children: [
                        AppStatCard(
                          title: s.totalMembers,
                          value: '${members['total'] ?? 0}',
                          subtitle: '${members['active'] ?? 0} ${s.activeMembers}',
                          icon: Icons.people_outline_rounded,
                          accentColor: AppColors.primaryBlue,
                          onTap: () => context.go('/members'),
                        ),
                        AppStatCard(
                          title: s.collected,
                          value: MoneyFormat.formatMinor(finances['receivedPayments'] ?? 0),
                          subtitle: '${s.monthCollection}: ${MoneyFormat.formatMinor(finances['monthPayments'] ?? 0)}',
                          icon: Icons.payments_outlined,
                          accentColor: AppColors.success,
                          onTap: () => context.push('/payments/history'),
                        ),
                        AppStatCard(
                          title: s.outstanding,
                          value: MoneyFormat.formatMinor(finances['outstandingPayments'] ?? 0),
                          subtitle: '${s.todayPayments}: ${MoneyFormat.formatMinor(finances['todayPayments'] ?? 0)}',
                          icon: Icons.account_balance_wallet_outlined,
                          accentColor: AppColors.warning,
                          onTap: () => context.push('/payments/calendar'),
                        ),
                        AppStatCard(
                          title: s.overdue,
                          value: MoneyFormat.formatMinor(finances['overduePayments'] ?? 0),
                          subtitle: '${s.penalties}: ${MoneyFormat.formatMinor(finances['totalPenalties'] ?? 0)}',
                          icon: Icons.warning_amber_rounded,
                          accentColor: AppColors.danger,
                          onTap: () => context.push('/payments/penalties'),
                        ),
                      ],
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    AppSectionHeader(title: s.quickActions),
                    Row(
                      children: [
                        Expanded(
                          child: _QuickActionTile(
                            icon: Icons.person_add_alt_1_rounded,
                            label: s.addMember,
                            color: AppColors.primaryBlue,
                            onTap: () => context.push('/members/add'),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: _QuickActionTile(
                            icon: Icons.add_card_rounded,
                            label: s.recordPayment,
                            color: AppColors.success,
                            onTap: () => context.push('/payments/record'),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: _QuickActionTile(
                            icon: Icons.sms_outlined,
                            label: s.sendSms,
                            color: AppColors.info,
                            onTap: () => context.push('/sms'),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: _QuickActionTile(
                            icon: Icons.bar_chart_rounded,
                            label: s.reports,
                            color: AppColors.primaryNavy,
                            onTap: () => context.push('/reports'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    AppSectionHeader(
                      title: '${s.todaysDue} (${todayDue.length})',
                      actionLabel: s.viewAll,
                      onAction: () => context.push('/payments/calendar'),
                    ),
                    if (todayDue.isEmpty)
                      const _EmptySectionCard(icon: Icons.event_available_outlined, text: 'No payments due today')
                    else
                      ...todayDue.take(10).map((raw) {
                        final o = Map<String, dynamic>.from(raw as Map);
                        final name = (o['memberName'] ?? 'Member').toString();
                        final amt = MoneyFormat.formatMinor(o['outstandingMinor'] ?? o['amountMinor'] ?? 0);
                        return Card(
                          margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                          child: Padding(
                            padding: const EdgeInsets.all(AppSpacing.md),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    AppMemberAvatar(name: name),
                                    const SizedBox(width: AppSpacing.compact),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(s.hasPaidQuestion(name, amt), style: AppTypography.cardHeading),
                                          Text('Due: ${o['dueDate'] ?? ''}', style: AppTypography.supporting),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: AppSpacing.compact),
                                Row(
                                  children: [
                                    Expanded(
                                      child: FilledButton.icon(
                                        style: FilledButton.styleFrom(backgroundColor: AppColors.success),
                                        onPressed: () => _markDone(o),
                                        icon: const Icon(Icons.check, size: 18),
                                        label: Text(s.done),
                                      ),
                                    ),
                                    const SizedBox(width: AppSpacing.sm),
                                    Expanded(
                                      child: OutlinedButton.icon(
                                        style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
                                        onPressed: () => _markNotPaid(o),
                                        icon: const Icon(Icons.close, size: 18),
                                        label: Text(s.notPaid),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        );
                      }),
                    const SizedBox(height: AppSpacing.xl),
                    AppSectionHeader(
                      title: '${s.overdueMembers} (${overdueList.length})',
                      actionLabel: s.viewAll,
                      onAction: () => context.push('/payments/calendar'),
                    ),
                    if (overdueList.isEmpty)
                      const _EmptySectionCard(icon: Icons.verified_outlined, text: 'No overdue installments')
                    else
                      ...overdueList.take(10).map((raw) {
                        final m = Map<String, dynamic>.from(raw as Map);
                        final name = (m['memberName'] ?? m['fullName'] ?? '').toString();
                        final days = m['daysOverdue'] ?? 0;
                        final principal = MoneyFormat.formatMinor(m['principalOutstandingMinor'] ?? m['amountMinor'] ?? 0);
                        final penalty = MoneyFormat.formatMinor(m['penaltyOutstandingMinor'] ?? m['penaltyMinor'] ?? 0);
                        final total = MoneyFormat.formatMinor(m['outstandingMinor'] ?? m['amountMinor'] ?? 0);
                        return Card(
                          margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                          child: Padding(
                            padding: const EdgeInsets.all(AppSpacing.md),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    AppMemberAvatar(
                                      name: name.isNotEmpty ? name : 'M',
                                      backgroundColor: AppColors.danger.withValues(alpha: 0.10),
                                      textColor: AppColors.danger,
                                    ),
                                    const SizedBox(width: AppSpacing.compact),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(name, style: AppTypography.cardHeading),
                                          Text('$days ${s.daysOverdue} • Due ${m['dueDate'] ?? ''}', style: const TextStyle(fontSize: 12, color: AppColors.danger, fontWeight: FontWeight.w600)),
                                        ],
                                      ),
                                    ),
                                    Text(total, style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w700, fontSize: 15)),
                                  ],
                                ),
                                const SizedBox(height: AppSpacing.sm),
                                Text('${s.principal}: $principal  •  ${s.penalties}: $penalty  •  ${s.total}: $total', style: AppTypography.supporting),
                                if (m['graceUntil'] != null) ...[
                                  const SizedBox(height: 4),
                                  Text('Grace until: ${m['graceUntil']}', style: const TextStyle(fontSize: 12, color: AppColors.primaryBlue, fontWeight: FontWeight.w600)),
                                ],
                                const SizedBox(height: AppSpacing.compact),
                                Wrap(
                                  spacing: AppSpacing.sm,
                                  runSpacing: AppSpacing.xs,
                                  children: [
                                    ActionChip(
                                      avatar: const Icon(Icons.payments_outlined, size: 16),
                                      label: Text(s.recordPayment),
                                      onPressed: () => context.push('/payments/record?memberId=${m['memberId'] ?? ''}'),
                                    ),
                                    ActionChip(
                                      avatar: const Icon(Icons.more_time, size: 16),
                                      label: Text(s.grantExtension),
                                      onPressed: () => _grantExtensionDialog(m, s),
                                    ),
                                    ActionChip(
                                      avatar: const Icon(Icons.gavel, size: 16),
                                      label: Text(s.waivePenalty),
                                      onPressed: () => context.push('/payments/penalties'),
                                    ),
                                    ActionChip(
                                      avatar: const Icon(Icons.sms_outlined, size: 16),
                                      label: Text(s.sendSmsNow),
                                      onPressed: () => _sendOverdueSmsNow(m),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        );
                      }),
                    const SizedBox(height: AppSpacing.xl),
                    AppSectionHeader(
                      title: '${s.recentPayments} (${recentPayments.length})',
                      actionLabel: s.viewAll,
                      onAction: () => context.push('/payments/history'),
                    ),
                    if (recentPayments.isEmpty)
                      _EmptySectionCard(icon: Icons.receipt_long_outlined, text: s.noPaymentsFound)
                    else
                      ...recentPayments.take(5).map((raw) {
                        final p = Map<String, dynamic>.from(raw as Map);
                        return Card(
                          margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                          child: ListTile(
                            contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 4),
                            leading: Container(
                              width: 42,
                              height: 42,
                              decoration: BoxDecoration(
                                color: AppColors.success.withValues(alpha: 0.10),
                                borderRadius: BorderRadius.circular(12),
                              ),
                              child: const Icon(Icons.check_rounded, color: AppColors.success),
                            ),
                            title: Text((p['memberName'] ?? p['receiptNumber'] ?? 'Payment').toString(), style: AppTypography.cardHeading),
                            subtitle: Text('${p['method'] ?? ''} • ${p['paymentDate'] ?? ''} • ${p['receiptNumber'] ?? ''}', style: AppTypography.supporting),
                            trailing: Text(
                              MoneyFormat.formatMinor(p['amountMinor'] ?? 0),
                              style: const TextStyle(color: AppColors.success, fontWeight: FontWeight.w700),
                            ),
                          ),
                        );
                      }),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _QuickActionTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;

  const _QuickActionTile({
    required this.icon,
    required this.label,
    required this.color,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.10),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Icon(icon, color: color, size: 20),
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppColors.textPrimary),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _EmptySectionCard extends StatelessWidget {
  final IconData icon;
  final String text;
  const _EmptySectionCard({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Row(
          children: [
            Icon(icon, color: AppColors.textMuted, size: 20),
            const SizedBox(width: AppSpacing.compact),
            Expanded(child: Text(text, style: AppTypography.supporting)),
          ],
        ),
      ),
    );
  }
}
