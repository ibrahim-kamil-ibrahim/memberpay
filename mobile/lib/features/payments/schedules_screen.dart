import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../members/members_cubit.dart';
import 'payments_repository.dart';

class SchedulesScreen extends StatefulWidget {
  final String? memberId;
  const SchedulesScreen({super.key, this.memberId});

  @override
  State<SchedulesScreen> createState() => _SchedulesScreenState();
}

class _SchedulesScreenState extends State<SchedulesScreen> {
  bool _loading = true;
  String? _error;
  String _statusFilter = 'ALL';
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
      final list = await sl<PaymentsRepository>().listSchedules(
        memberId: widget.memberId,
        status: _statusFilter,
      );
      setState(() => _items = list);
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _createSheet() async {
    final membersData = await sl<MembersRepository>().listMembers(status: 'ACTIVE', pageSize: 100);
    final members = (membersData['items'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
    if (!mounted) return;
    if (members.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Add an active member first')));
      return;
    }

    String selectedMember = widget.memberId ?? members.first['id'].toString();
    final s = AppStrings.of(context.read<LocaleCubit>().state);
    String recurrence = 'MONTHLY';
    int intervalMonths = 1;
    String prefillForMember(String id) {
      final m = members.firstWhere((e) => e['id'].toString() == id, orElse: () => {});
      final def = m['defaultAmountMinor'];
      if (def == null) return '';
      final minor = BigInt.tryParse(def.toString()) ?? BigInt.zero;
      if (minor <= BigInt.zero) return '';
      return '${minor ~/ BigInt.from(100)}.${(minor % BigInt.from(100)).toString().padLeft(2, '0')}';
    }

    final amountCtrl = TextEditingController(text: prefillForMember(selectedMember));
    final startCtrl = TextEditingController(text: DateTime.now().toIso8601String().substring(0, 10));
    final graceCtrl = TextEditingController(text: '0');

    final created = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, MediaQuery.viewInsetsOf(ctx).bottom + AppSpacing.lg),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text('New Payment Schedule', style: AppTypography.sectionHeading),
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: selectedMember,
                  decoration: const InputDecoration(labelText: 'Member'),
                  items: members
                      .map((m) => DropdownMenuItem(value: m['id'].toString(), child: Text(m['fullName'].toString())))
                      .toList(),
                  onChanged: (v) {
                    setSheet(() {
                      selectedMember = v ?? selectedMember;
                      final p = prefillForMember(selectedMember);
                      if (p.isNotEmpty) amountCtrl.text = p;
                    });
                  },
                ),
                const SizedBox(height: AppSpacing.compact),
                DropdownButtonFormField<String>(
                  initialValue: recurrence,
                  decoration: const InputDecoration(labelText: 'Frequency'),
                  items: const [
                    DropdownMenuItem(value: 'ONE_TIME', child: Text('One-time')),
                    DropdownMenuItem(value: 'DAILY', child: Text('Daily')),
                    DropdownMenuItem(value: 'WEEKLY', child: Text('Weekly')),
                    DropdownMenuItem(value: 'MONTHLY', child: Text('Monthly / Periodic')),
                  ],
                  onChanged: (v) => setSheet(() => recurrence = v ?? 'MONTHLY'),
                ),
                if (recurrence == 'MONTHLY') ...[
                  const SizedBox(height: AppSpacing.compact),
                  DropdownButtonFormField<int>(
                    initialValue: intervalMonths,
                    decoration: InputDecoration(labelText: s.intervalMonths),
                    items: List.generate(
                      12,
                      (i) => DropdownMenuItem(value: i + 1, child: Text(s.everyNMonths(i + 1))),
                    ),
                    onChanged: (v) => setSheet(() => intervalMonths = v ?? 1),
                  ),
                ],
                const SizedBox(height: AppSpacing.compact),
                TextField(controller: amountCtrl, decoration: const InputDecoration(labelText: 'Amount (ETB)', suffixText: 'ETB'), keyboardType: TextInputType.number),
                const SizedBox(height: AppSpacing.compact),
                TextField(controller: startCtrl, decoration: const InputDecoration(labelText: 'Start Date (YYYY-MM-DD)')),
                const SizedBox(height: AppSpacing.compact),
                TextField(controller: graceCtrl, decoration: const InputDecoration(labelText: 'Grace Period (days)'), keyboardType: TextInputType.number),
                const SizedBox(height: AppSpacing.lg),
                AppPrimaryButton(
                  label: 'Create Schedule',
                  onPressed: () async {
                    final minor = MoneyFormat.toMinorString(amountCtrl.text);
                    if (minor == null) return;
                    await sl<PaymentsRepository>().createSchedule({
                      'memberId': selectedMember,
                      'amountMinor': minor,
                      'startDate': startCtrl.text.trim(),
                      'recurrenceType': recurrence,
                      if (recurrence == 'MONTHLY') 'intervalMonths': intervalMonths,
                      'gracePeriodDays': int.tryParse(graceCtrl.text) ?? 0,
                    });
                    if (ctx.mounted) Navigator.pop(ctx, true);
                  },
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (created == true) _load();
  }

  Future<void> _editSheet(Map<String, dynamic> sc, AppStrings s) async {
    final minor = BigInt.tryParse((sc['amountMinor'] ?? '0').toString()) ?? BigInt.zero;
    final amountCtrl = TextEditingController(
      text: '${minor ~/ BigInt.from(100)}.${(minor % BigInt.from(100)).toString().padLeft(2, '0')}',
    );
    final initialDue = (sc['dueDate'] ?? sc['nextDueDate'] ?? '').toString();
    final dueCtrl = TextEditingController(text: initialDue);
    final graceCtrl = TextEditingController(text: (sc['gracePeriodDays'] ?? 0).toString());

    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, MediaQuery.viewInsetsOf(ctx).bottom + AppSpacing.lg),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('${s.editSchedule} • ${sc['memberName'] ?? sc['recurrenceType']}', style: AppTypography.sectionHeading),
              const SizedBox(height: AppSpacing.md),
              TextField(controller: amountCtrl, decoration: const InputDecoration(labelText: 'Amount (ETB)', suffixText: 'ETB'), keyboardType: const TextInputType.numberWithOptions(decimal: true)),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: dueCtrl, decoration: InputDecoration(labelText: s.nextDueDate)),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: graceCtrl, decoration: InputDecoration(labelText: s.gracePeriodDays), keyboardType: TextInputType.number),
              const SizedBox(height: AppSpacing.lg),
              AppPrimaryButton(
                label: s.save,
                onPressed: () async {
                  final newMinor = MoneyFormat.toMinorString(amountCtrl.text);
                  if (newMinor == null) return;
                  final dueText = dueCtrl.text.trim();
                  try {
                    await sl<PaymentsRepository>().updateSchedule(sc['id'].toString(), {
                      'amountMinor': newMinor,
                      if (dueText.isNotEmpty && dueText != initialDue) 'dueDate': dueText,
                      'gracePeriodDays': int.tryParse(graceCtrl.text) ?? 0,
                    });
                    if (ctx.mounted) Navigator.pop(ctx, true);
                  } catch (e) {
                    if (ctx.mounted) {
                      ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
                    }
                  }
                },
              ),
            ],
          ),
        ),
      ),
    );
    if (saved == true) _load();
  }

  Future<void> _action(String id, String act) async {
    try {
      await sl<PaymentsRepository>().scheduleAction(id, act);
      _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    return Scaffold(
      appBar: AppBar(
        title: Text('${s.schedules} (${_items.length})'),
        actions: [
          IconButton(tooltip: 'New Schedule', icon: const Icon(Icons.add), onPressed: _createSheet),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        backgroundColor: AppColors.primaryBlue,
        foregroundColor: Colors.white,
        onPressed: _createSheet,
        icon: const Icon(Icons.add),
        label: const Text('New Schedule'),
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
                  children: ['ALL', 'ACTIVE', 'PAUSED', 'CANCELLED'].map((st) {
                    return Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: FilterChip(
                        label: Text(st),
                        selected: _statusFilter == st,
                        onSelected: (_) {
                          setState(() => _statusFilter = st);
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
                        : _items.isEmpty
                            ? EmptyStateView(icon: Icons.event_repeat_outlined, title: s.noSchedulesFound)
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 96),
                                  itemCount: _items.length,
                                  itemBuilder: (context, idx) {
                                    final sc = _items[idx];
                                    final st = (sc['status'] ?? 'ACTIVE').toString();
                                    return Card(
                                      margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                                      child: ListTile(
                                        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
                                        title: Text(
                                          '${sc['memberName'] ?? sc['recurrenceType']} • ${MoneyFormat.formatMinor(sc['amountMinor'] ?? 0)}',
                                          style: AppTypography.cardHeading,
                                        ),
                                        subtitle: Text(
                                          '${sc['recurrenceType']} • Next due: ${sc['nextDueDate'] ?? sc['dueDate'] ?? '-'} • Grace: ${sc['gracePeriodDays'] ?? 0}d',
                                          style: AppTypography.supporting,
                                        ),
                                        trailing: PopupMenuButton<String>(
                                          onSelected: (act) {
                                            if (act == 'edit') {
                                              _editSheet(sc, s);
                                            } else {
                                              _action(sc['id'].toString(), act);
                                            }
                                          },
                                          itemBuilder: (_) => [
                                            if (st != 'CANCELLED') PopupMenuItem(value: 'edit', child: Text(s.editSchedule)),
                                            if (st == 'ACTIVE') const PopupMenuItem(value: 'pause', child: Text('Pause')),
                                            if (st == 'PAUSED') const PopupMenuItem(value: 'resume', child: Text('Resume')),
                                            if (st != 'CANCELLED') const PopupMenuItem(value: 'cancel', child: Text('Cancel')),
                                          ],
                                          child: StatusBadge.fromStatus(st),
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
