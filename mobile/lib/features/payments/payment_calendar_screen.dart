import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:intl/intl.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import 'payments_repository.dart';

class PaymentCalendarScreen extends StatefulWidget {
  const PaymentCalendarScreen({super.key});

  @override
  State<PaymentCalendarScreen> createState() => _PaymentCalendarScreenState();
}

class _PaymentCalendarScreenState extends State<PaymentCalendarScreen> {
  String _view = 'upcoming';
  DateTime _focusedMonth = DateTime(DateTime.now().year, DateTime.now().month);
  String? _selectedDate;
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _items = [];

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
      final list = await sl<PaymentsRepository>().listOccurrences(view: _view);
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
    final dueDates = _items.map((e) => (e['dueDate'] ?? '').toString()).toSet();
    final filtered = _selectedDate == null
        ? _items
        : _items.where((e) => (e['dueDate'] ?? '').toString() == _selectedDate).toList();

    final daysInMonth = DateUtils.getDaysInMonth(_focusedMonth.year, _focusedMonth.month);
    final firstWeekday = DateTime(_focusedMonth.year, _focusedMonth.month, 1).weekday % 7;

    return Scaffold(
      appBar: AppBar(title: Text(s.paymentCalendar)),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                child: SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'upcoming', label: Text('Upcoming')),
                    ButtonSegment(value: 'overdue', label: Text('Overdue')),
                    ButtonSegment(value: 'open', label: Text('Open')),
                    ButtonSegment(value: 'all', label: Text('All')),
                  ],
                  selected: {_view},
                  onSelectionChanged: (sel) {
                    setState(() {
                      _view = sel.first;
                      _selectedDate = null;
                    });
                    _load();
                  },
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.all(AppSpacing.compact),
                    child: Column(
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            IconButton(
                              tooltip: 'Previous month',
                              icon: const Icon(Icons.chevron_left),
                              onPressed: () => setState(() => _focusedMonth = DateTime(_focusedMonth.year, _focusedMonth.month - 1)),
                            ),
                            Text(DateFormat('MMMM yyyy').format(_focusedMonth), style: AppTypography.cardHeading),
                            IconButton(
                              tooltip: 'Next month',
                              icon: const Icon(Icons.chevron_right),
                              onPressed: () => setState(() => _focusedMonth = DateTime(_focusedMonth.year, _focusedMonth.month + 1)),
                            ),
                          ],
                        ),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceAround,
                          children: ['S', 'M', 'T', 'W', 'T', 'F', 'S']
                              .map((d) => SizedBox(width: 32, child: Center(child: Text(d, style: AppTypography.supporting))))
                              .toList(),
                        ),
                        const SizedBox(height: 6),
                        GridView.builder(
                          shrinkWrap: true,
                          physics: const NeverScrollableScrollPhysics(),
                          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 7,
                            mainAxisSpacing: 2,
                            crossAxisSpacing: 2,
                            childAspectRatio: 1.2,
                          ),
                          itemCount: firstWeekday + daysInMonth,
                          itemBuilder: (context, index) {
                            if (index < firstWeekday) return const SizedBox.shrink();
                            final day = index - firstWeekday + 1;
                            final iso = '${_focusedMonth.year}-${_focusedMonth.month.toString().padLeft(2, '0')}-${day.toString().padLeft(2, '0')}';
                            final hasDue = dueDates.contains(iso);
                            final isSelected = _selectedDate == iso;

                            return InkWell(
                              borderRadius: BorderRadius.circular(8),
                              onTap: () => setState(() => _selectedDate = isSelected ? null : iso),
                              child: Container(
                                decoration: BoxDecoration(
                                  color: isSelected ? AppColors.primaryBlue : null,
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Text(
                                      '$day',
                                      style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: isSelected || hasDue ? FontWeight.w700 : FontWeight.w400,
                                        color: isSelected ? Colors.white : AppColors.textPrimary,
                                      ),
                                    ),
                                    if (hasDue)
                                      Container(
                                        width: 5,
                                        height: 5,
                                        margin: const EdgeInsets.only(top: 2),
                                        decoration: BoxDecoration(
                                          color: isSelected ? Colors.white : AppColors.primaryBlue,
                                          shape: BoxShape.circle,
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(height: AppSpacing.sm),
              Expanded(
                child: _loading
                    ? const LoadingStateView()
                    : _error != null
                        ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
                        : filtered.isEmpty
                            ? EmptyStateView(icon: Icons.event_available, title: s.noData)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.lg),
                                  itemCount: filtered.length,
                                  itemBuilder: (context, idx) {
                                    final o = filtered[idx];
                                    return Card(
                                      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                                      child: ListTile(
                                        title: Text((o['memberName'] ?? o['member']?['fullName'] ?? 'Member').toString(), style: AppTypography.cardHeading),
                                        subtitle: Text('Due: ${o['dueDate']} • Paid: ${MoneyFormat.formatMinor(o['paidMinor'] ?? 0)}', style: AppTypography.supporting),
                                        trailing: Column(
                                          mainAxisAlignment: MainAxisAlignment.center,
                                          crossAxisAlignment: CrossAxisAlignment.end,
                                          children: [
                                            Text(MoneyFormat.formatMinor(o['amountMinor'] ?? 0), style: const TextStyle(fontWeight: FontWeight.w700)),
                                            const SizedBox(height: 4),
                                            StatusBadge.fromStatus((o['status'] ?? 'OPEN').toString()),
                                          ],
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
