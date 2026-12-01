import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:open_filex/open_filex.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import 'reports_repository.dart';

class ReportsScreen extends StatefulWidget {
  const ReportsScreen({super.key});

  @override
  State<ReportsScreen> createState() => _ReportsScreenState();
}

class _ReportsScreenState extends State<ReportsScreen> {
  String _period = 'monthly';
  bool _loading = true;
  String? _error;
  Map<String, dynamic>? _report;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final data = await sl<ReportsRepository>().fetchReport(period: _period);
      setState(() => _report = data);
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _export(String format) async {
    try {
      final file = await sl<ReportsRepository>().downloadExport(format: format, period: _period);
      await OpenFilex.open(file.path);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final totals = _report?['totals'] as Map<String, dynamic>?;
    final byMethod = (_report?['byMethod'] as List? ?? []);
    final collectedTotal = BigInt.tryParse((totals?['collectedIncome'] ?? '0').toString()) ?? BigInt.zero;

    return Scaffold(
      appBar: AppBar(
        title: Text(s.reports),
        actions: [
          IconButton(icon: const Icon(Icons.picture_as_pdf_outlined), tooltip: 'Export PDF', onPressed: () => _export('pdf')),
          IconButton(icon: const Icon(Icons.table_chart_outlined), tooltip: 'Export Excel', onPressed: () => _export('excel')),
        ],
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: Column(
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                child: Row(
                  children: ['daily', 'weekly', 'monthly', 'yearly'].map((p) {
                    return Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: FilterChip(
                        label: Text(p.toUpperCase()),
                        selected: _period == p,
                        onSelected: (_) {
                          setState(() => _period = p);
                          _load();
                        },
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
                        : _report == null
                            ? EmptyStateView(icon: Icons.bar_chart_outlined, title: s.noReportsFound)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView(
                                  padding: const EdgeInsets.all(AppSpacing.lg),
                                  children: [
                                    Text(
                                      'Period: ${_report?['range']?['from']} → ${_report?['range']?['to']}',
                                      style: AppTypography.supporting,
                                    ),
                                    const SizedBox(height: AppSpacing.compact),
                                    Card(
                                      child: Padding(
                                        padding: const EdgeInsets.all(AppSpacing.md),
                                        child: Column(
                                          children: [
                                            _ReportRow('Actual Cash Collected', MoneyFormat.formatMinor(totals?['collectedIncome'] ?? 0), AppColors.success),
                                            const Divider(height: 18),
                                            _ReportRow('Outstanding Balance', MoneyFormat.formatMinor(totals?['outstandingBalance'] ?? 0), AppColors.warning),
                                            const Divider(height: 18),
                                            _ReportRow('Overdue Balance', MoneyFormat.formatMinor(totals?['overdueBalance'] ?? 0), AppColors.danger),
                                            const Divider(height: 18),
                                            _ReportRow('Penalties Applied', MoneyFormat.formatMinor(totals?['penaltiesApplied'] ?? 0), AppColors.textPrimary),
                                            const Divider(height: 18),
                                            _ReportRow('Penalties Waived', MoneyFormat.formatMinor(totals?['penaltiesWaived'] ?? 0), AppColors.primaryBlue),
                                          ],
                                        ),
                                      ),
                                    ),
                                    const SizedBox(height: AppSpacing.xl),
                                    const AppSectionHeader(title: 'Payment Method Distribution'),
                                    Card(
                                      child: Padding(
                                        padding: const EdgeInsets.all(AppSpacing.md),
                                        child: Column(
                                          children: byMethod.map((raw) {
                                            final row = Map<String, dynamic>.from(raw as Map);
                                            final methodMinor = BigInt.tryParse((row['totalMinor'] ?? '0').toString()) ?? BigInt.zero;
                                            final ratio = collectedTotal > BigInt.zero ? (methodMinor.toDouble() / collectedTotal.toDouble()).clamp(0.0, 1.0) : 0.0;
                                            return Padding(
                                              padding: const EdgeInsets.only(bottom: AppSpacing.compact),
                                              child: Column(
                                                crossAxisAlignment: CrossAxisAlignment.start,
                                                children: [
                                                  Row(
                                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                                    children: [
                                                      Text('${row['method']} (${row['count']})', style: AppTypography.body.copyWith(fontWeight: FontWeight.w600)),
                                                      Text(MoneyFormat.formatMinor(methodMinor), style: const TextStyle(fontWeight: FontWeight.w700)),
                                                    ],
                                                  ),
                                                  const SizedBox(height: 6),
                                                  ClipRRect(
                                                    borderRadius: BorderRadius.circular(4),
                                                    child: LinearProgressIndicator(
                                                      value: ratio,
                                                      minHeight: 7,
                                                      backgroundColor: AppColors.secondarySurface,
                                                      color: AppColors.primaryBlue,
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            );
                                          }).toList(),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(height: AppSpacing.lg),
                                    Row(
                                      children: [
                                        Expanded(
                                          child: AppSecondaryButton(
                                            label: 'Export PDF',
                                            icon: Icons.picture_as_pdf_outlined,
                                            onPressed: () => _export('pdf'),
                                          ),
                                        ),
                                        const SizedBox(width: AppSpacing.compact),
                                        Expanded(
                                          child: AppPrimaryButton(
                                            label: 'Export Excel',
                                            icon: Icons.table_chart_outlined,
                                            onPressed: () => _export('excel'),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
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

class _ReportRow extends StatelessWidget {
  final String label;
  final String value;
  final Color color;
  const _ReportRow(this.label, this.value, this.color);

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(label, style: AppTypography.body),
        Text(value, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: color)),
      ],
    );
  }
}
