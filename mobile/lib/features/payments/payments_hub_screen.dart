import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../dashboard/dashboard_cubit.dart';

class PaymentsHubScreen extends StatelessWidget {
  const PaymentsHubScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final dashState = context.watch<DashboardCubit>().state;
    final finances = dashState is DashboardLoaded
        ? Map<String, dynamic>.from((dashState.data['finances'] as Map?) ?? {})
        : <String, dynamic>{};
    final isTablet = ResponsiveLayout.isTablet(context);

    final items = [
      (s.recordPayment, 'Confirm full, partial, or advance payment', Icons.add_card_rounded, AppColors.success, '/payments/record'),
      (s.schedules, 'Create, pause, resume, or cancel schedules', Icons.event_repeat_rounded, AppColors.primaryBlue, '/payments/schedules'),
      (s.paymentCalendar, 'View monthly due dates and overdue items', Icons.calendar_month_rounded, AppColors.primaryNavy, '/payments/calendar'),
      (s.paymentHistory, 'View all recorded payments and receipts', Icons.receipt_long_rounded, AppColors.info, '/payments/history'),
      (s.penaltyManagement, 'Configure rules, waive, or review penalties', Icons.gavel_rounded, AppColors.danger, '/payments/penalties'),
    ];

    return Scaffold(
      appBar: AppBar(title: Text(s.payments)),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              if (finances.isNotEmpty) ...[
                Card(
                  color: AppColors.primaryNavy,
                  child: Padding(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(s.collected, style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 12)),
                              const SizedBox(height: 4),
                              Text(
                                MoneyFormat.formatMinor(finances['receivedPayments'] ?? 0),
                                style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w700),
                              ),
                            ],
                          ),
                        ),
                        Container(width: 1, height: 36, color: Colors.white.withValues(alpha: 0.2)),
                        const SizedBox(width: AppSpacing.md),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(s.outstanding, style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 12)),
                              const SizedBox(height: 4),
                              Text(
                                MoneyFormat.formatMinor(finances['outstandingPayments'] ?? 0),
                                style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w700),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: AppSpacing.lg),
              ],
              if (isTablet)
                GridView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 2,
                    mainAxisSpacing: AppSpacing.compact,
                    crossAxisSpacing: AppSpacing.compact,
                    childAspectRatio: 3.1,
                  ),
                  itemCount: items.length,
                  itemBuilder: (context, idx) => _HubCard(item: items[idx]),
                )
              else
                ...items.map((item) => Padding(
                      padding: const EdgeInsets.only(bottom: AppSpacing.compact),
                      child: _HubCard(item: item),
                    )),
            ],
          ),
        ),
      ),
    );
  }
}

class _HubCard extends StatelessWidget {
  final (String, String, IconData, Color, String) item;
  const _HubCard({required this.item});

  @override
  Widget build(BuildContext context) {
    final (title, subtitle, icon, color, route) = item;
    return Card(
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 10),
        leading: Container(
          width: 46,
          height: 46,
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: Icon(icon, color: color, size: 22),
        ),
        title: Text(title, style: AppTypography.cardHeading),
        subtitle: Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(subtitle, style: AppTypography.supporting),
        ),
        trailing: const Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
        onTap: () => context.push(route),
      ),
    );
  }
}
