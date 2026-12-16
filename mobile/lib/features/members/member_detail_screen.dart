import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../payments/payments_repository.dart';
import 'member_actions.dart';
import 'members_cubit.dart';

class MemberDetailScreen extends StatefulWidget {
  final String memberId;
  const MemberDetailScreen({super.key, required this.memberId});

  @override
  State<MemberDetailScreen> createState() => _MemberDetailScreenState();
}

class _MemberDetailScreenState extends State<MemberDetailScreen> {
  Map<String, dynamic>? _summary;
  bool _loading = true;
  String? _error;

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
      final data = await sl<MembersRepository>().getMemberSummary(widget.memberId);
      setState(() => _summary = data);
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _toggleArchive(bool currentlyArchived) async {
    final ok = await showConfirmDialog(
      context,
      title: currentlyArchived ? 'Restore Member' : 'Archive Member',
      message: currentlyArchived
          ? 'Restore this member to active status?'
          : 'Archive this member? Financial history will be preserved.',
      destructive: !currentlyArchived,
    );
    if (!ok) return;
    try {
      if (currentlyArchived) {
        await sl<MembersRepository>().restoreMember(widget.memberId);
      } else {
        await sl<MembersRepository>().archiveMember(widget.memberId);
      }
      _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    }
  }

  Future<void> _deleteMember(Map<String, dynamic> member) async {
    final outcome = await confirmDeleteMember(
      context,
      members: sl<MembersRepository>(),
      payments: sl<PaymentsRepository>(),
      memberId: widget.memberId,
      memberName: member['fullName'].toString(),
    );
    if (!mounted) return;
    switch (outcome) {
      case DeleteOutcome.deleted:
        // Leave the detail screen; the caller refreshes the list.
        context.pop(true);
      case DeleteOutcome.archived:
      case DeleteOutcome.failed:
        _load();
      case DeleteOutcome.cancelled:
        break;
    }
  }

  Future<void> _addScheduleSheet(Map<String, dynamic> member, AppStrings s) async {
    String recurrence = 'MONTHLY';
    int intervalMonths = 1;
    final def = member['defaultAmountMinor'];
    String initialAmt = '';
    if (def != null) {
      final minor = BigInt.tryParse(def.toString()) ?? BigInt.zero;
      if (minor > BigInt.zero) {
        initialAmt = '${minor ~/ BigInt.from(100)}.${(minor % BigInt.from(100)).toString().padLeft(2, '0')}';
      }
    }
    final amountCtrl = TextEditingController(text: initialAmt);
    final startCtrl = TextEditingController(text: DateTime.now().toIso8601String().substring(0, 10));
    final graceCtrl = TextEditingController(text: '0');

    final created = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => SafeArea(
          top: false,
          child: Padding(
            padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, MediaQuery.viewInsetsOf(ctx).bottom + AppSpacing.lg),
            child: SingleChildScrollView(
              child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('${s.addPayment} • ${member['fullName']}', style: AppTypography.sectionHeading),
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: recurrence,
                  decoration: const InputDecoration(labelText: 'Frequency'),
                  items: const [
                    DropdownMenuItem(value: 'MONTHLY', child: Text('Monthly / Periodic')),
                    DropdownMenuItem(value: 'ONE_TIME', child: Text('One-time')),
                    DropdownMenuItem(value: 'WEEKLY', child: Text('Weekly')),
                    DropdownMenuItem(value: 'DAILY', child: Text('Daily')),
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
                TextField(
                  controller: amountCtrl,
                  decoration: const InputDecoration(labelText: 'Amount (ETB)', suffixText: 'ETB'),
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                ),
                const SizedBox(height: AppSpacing.compact),
                TextField(controller: startCtrl, decoration: const InputDecoration(labelText: 'Start Date (YYYY-MM-DD)')),
                const SizedBox(height: AppSpacing.compact),
                TextField(controller: graceCtrl, decoration: const InputDecoration(labelText: 'Grace Period (days)'), keyboardType: TextInputType.number),
                const SizedBox(height: AppSpacing.lg),
                AppPrimaryButton(
                  label: s.save,
                  onPressed: () async {
                    final minor = MoneyFormat.toMinorString(amountCtrl.text);
                    if (minor == null) {
                      ScaffoldMessenger.of(ctx).showSnackBar(const SnackBar(content: Text('Enter a valid amount')));
                      return;
                    }
                    try {
                      await sl<PaymentsRepository>().createSchedule({
                        'memberId': widget.memberId,
                        'amountMinor': minor,
                        'startDate': startCtrl.text.trim(),
                        'recurrenceType': recurrence,
                        if (recurrence == 'MONTHLY') 'intervalMonths': intervalMonths,
                        'gracePeriodDays': int.tryParse(graceCtrl.text) ?? 0,
                      });
                      if (ctx.mounted) Navigator.pop(ctx, true);
                    } catch (e) {
                      if (ctx.mounted) {
                        ScaffoldMessenger.of(ctx).showSnackBar(
                          SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger),
                        );
                      }
                    }
                    },
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    if (created == true) _load();
  }

  Future<void> _editScheduleSheet(Map<String, dynamic> sc, AppStrings s) async {
    final minor = BigInt.tryParse((sc['amountMinor'] ?? '0').toString()) ?? BigInt.zero;
    final amountCtrl = TextEditingController(
      text: '${minor ~/ BigInt.from(100)}.${(minor % BigInt.from(100)).toString().padLeft(2, '0')}',
    );
    final initialDue = (sc['dueDate'] ?? sc['nextDueDate'] ?? '').toString();
    final dueCtrl = TextEditingController(text: initialDue);
    final graceCtrl = TextEditingController(text: (sc['gracePeriodDays'] ?? 0).toString());
    final notesCtrl = TextEditingController(text: (sc['notes'] ?? '').toString());

    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, MediaQuery.viewInsetsOf(ctx).bottom + AppSpacing.lg),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('${s.editSchedule} • ${sc['recurrenceType']}', style: AppTypography.sectionHeading),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: amountCtrl,
                decoration: const InputDecoration(labelText: 'Amount (ETB)', suffixText: 'ETB'),
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
              ),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: dueCtrl, decoration: InputDecoration(labelText: s.nextDueDate)),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: graceCtrl, decoration: InputDecoration(labelText: s.gracePeriodDays), keyboardType: TextInputType.number),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: notesCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Notes')),
              const SizedBox(height: AppSpacing.lg),
              AppPrimaryButton(
                label: s.save,
                onPressed: () async {
                  final newMinor = MoneyFormat.toMinorString(amountCtrl.text);
                  if (newMinor == null) {
                    ScaffoldMessenger.of(ctx).showSnackBar(const SnackBar(content: Text('Enter a valid amount')));
                    return;
                  }
                  final dueText = dueCtrl.text.trim();
                  try {
                    await sl<PaymentsRepository>().updateSchedule(sc['id'].toString(), {
                      'amountMinor': newMinor,
                      if (dueText.isNotEmpty && dueText != initialDue) 'dueDate': dueText,
                      'gracePeriodDays': int.tryParse(graceCtrl.text) ?? 0,
                      'notes': notesCtrl.text.trim().isEmpty ? null : notesCtrl.text.trim(),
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
    if (updated == true) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Schedule updated'), backgroundColor: AppColors.success),
        );
      }
      _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final member = _summary?['member'] as Map<String, dynamic>?;
    final balance = member?['balance'] as Map<String, dynamic>?;
    final schedules = (_summary?['schedules'] as List? ?? []);
    final payments = (_summary?['recentPayments'] as List? ?? []);
    final penalties = (_summary?['penalties'] as List? ?? []);

    return Scaffold(
      appBar: AppBar(
        title: Text(member?['fullName']?.toString() ?? s.memberDetail),
        actions: [
          if (member != null)
            PopupMenuButton<String>(
              onSelected: (v) async {
                if (v == 'edit') {
                  final updated = await context.push<bool>('/members/${widget.memberId}/edit');
                  if (updated == true) _load();
                } else if (v == 'archive') {
                  _toggleArchive(member['status'] == 'ARCHIVED');
                } else if (v == 'delete') {
                  await _deleteMember(member);
                }
              },
              itemBuilder: (_) => [
                PopupMenuItem(value: 'edit', child: Text(s.editMember)),
                PopupMenuItem(
                  value: 'archive',
                  child: Text(member['status'] == 'ARCHIVED' ? 'Restore Member' : 'Archive Member'),
                ),
                const PopupMenuItem(
                  value: 'delete',
                  child: Text('Delete Member', style: TextStyle(color: AppColors.danger)),
                ),
              ],
            ),
        ],
      ),
      body: _loading
          ? const LoadingStateView()
          : _error != null
              ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: Center(
                    child: ConstrainedBox(
                      constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
                      child: ListView(
                        padding: const EdgeInsets.all(AppSpacing.lg),
                        children: [
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(AppSpacing.lg),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      AppMemberAvatar(name: member!['fullName'].toString(), radius: 28),
                                      const SizedBox(width: AppSpacing.md),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(member['fullName'].toString(), style: AppTypography.sectionHeading),
                                            const SizedBox(height: 2),
                                            Text(member['memberNumber'].toString(), style: AppTypography.supporting),
                                          ],
                                        ),
                                      ),
                                      StatusBadge.fromStatus(member['status'].toString()),
                                    ],
                                  ),
                                  const SizedBox(height: AppSpacing.md),
                                  Row(
                                    children: [
                                      const Icon(Icons.phone_outlined, size: 16, color: AppColors.textSecondary),
                                      const SizedBox(width: 6),
                                      Text(member['phoneNumber'].toString(), style: AppTypography.body),
                                      const SizedBox(width: AppSpacing.md),
                                      const Icon(Icons.location_on_outlined, size: 16, color: AppColors.textSecondary),
                                      const SizedBox(width: 6),
                                      Expanded(
                                        child: Text(
                                          (member['address'] ?? 'No address').toString(),
                                          style: AppTypography.body,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const Divider(height: 28),
                                  Row(
                                    children: [
                                      Expanded(child: _MiniMetric('Total Paid', MoneyFormat.formatMinor(balance?['principalPaid'] ?? 0), AppColors.success)),
                                      Expanded(child: _MiniMetric('Penalties', MoneyFormat.formatMinor(balance?['penaltyOutstanding'] ?? 0), AppColors.danger)),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: AppSpacing.md),
                          Wrap(
                            spacing: AppSpacing.sm,
                            runSpacing: AppSpacing.sm,
                            children: [
                              FilledButton.icon(
                                onPressed: () => _addScheduleSheet(member, s),
                                icon: const Icon(Icons.add_circle_outline, size: 18),
                                label: Text(s.addPayment),
                              ),
                              OutlinedButton.icon(
                                onPressed: () async {
                                  final ok = await context.push<bool>('/payments/record?memberId=${widget.memberId}');
                                  if (ok == true) _load();
                                },
                                icon: const Icon(Icons.payments_outlined, size: 18),
                                label: Text(s.recordPayment),
                              ),
                              OutlinedButton.icon(
                                onPressed: () => context.push('/payments/schedules?memberId=${widget.memberId}'),
                                icon: const Icon(Icons.event_repeat_outlined, size: 18),
                                label: Text(s.schedules),
                              ),
                              OutlinedButton.icon(
                                onPressed: () async {
                                  await context.push('/members/${widget.memberId}/statement');
                                  _load(); // credit may have changed after Apply Credit
                                },
                                icon: const Icon(Icons.stacked_line_chart_outlined, size: 18),
                                label: Text(s.viewStatement),
                              ),
                              OutlinedButton.icon(
                                onPressed: () => context.push('/sms'),
                                icon: const Icon(Icons.sms_outlined, size: 18),
                                label: Text(s.sendSms),
                              ),
                              OutlinedButton.icon(
                                onPressed: () => _toggleArchive(member['status'] == 'ARCHIVED'),
                                icon: Icon(member['status'] == 'ARCHIVED' ? Icons.restore : Icons.archive_outlined, size: 18),
                                label: Text(member['status'] == 'ARCHIVED' ? 'Restore' : 'Archive'),
                              ),
                              OutlinedButton.icon(
                                onPressed: () => _deleteMember(member),
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: AppColors.danger,
                                  side: const BorderSide(color: AppColors.danger),
                                ),
                                icon: const Icon(Icons.delete_outline, size: 18),
                                label: const Text('Delete'),
                              ),
                            ],
                          ),
                          const SizedBox(height: AppSpacing.xl),
                          AppSectionHeader(
                            title: 'Active Schedules (${schedules.length})',
                            actionLabel: s.viewAll,
                            onAction: () => context.push('/payments/schedules?memberId=${widget.memberId}'),
                          ),
                          if (schedules.isEmpty)
                            Card(child: Padding(padding: const EdgeInsets.all(AppSpacing.md), child: Text(s.noSchedulesFound, style: AppTypography.supporting)))
                          else
                            ...schedules.map((sc) {
                              final m = Map<String, dynamic>.from(sc as Map);
                              final st = (m['status'] ?? '').toString();
                              return Card(
                                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: ListTile(
                                  title: Text('${m['recurrenceType']} • ${MoneyFormat.formatMinor(m['amountMinor'] ?? 0)}', style: AppTypography.cardHeading),
                                  subtitle: Text('Due: ${m['dueDate'] ?? m['nextDueDate'] ?? '-'} • Grace: ${m['gracePeriodDays'] ?? 0}d', style: AppTypography.supporting),
                                  trailing: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      StatusBadge.fromStatus(st),
                                      if (st != 'CANCELLED')
                                        IconButton(
                                          tooltip: s.editSchedule,
                                          icon: const Icon(Icons.edit_outlined, size: 20, color: AppColors.primaryBlue),
                                          onPressed: () => _editScheduleSheet(m, s),
                                        ),
                                    ],
                                  ),
                                  onTap: st != 'CANCELLED' ? () => _editScheduleSheet(m, s) : null,
                                ),
                              );
                            }),
                          const SizedBox(height: AppSpacing.xl),
                          AppSectionHeader(
                            title: 'Payment History (${payments.length})',
                            actionLabel: s.viewAll,
                            onAction: () => context.push('/payments/history'),
                          ),
                          if (payments.isEmpty)
                            Card(child: Padding(padding: const EdgeInsets.all(AppSpacing.md), child: Text(s.noPaymentsFound, style: AppTypography.supporting)))
                          else
                            ...payments.take(10).map((p) {
                              final m = Map<String, dynamic>.from(p as Map);
                              return Card(
                                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: ListTile(
                                  title: Text(MoneyFormat.formatMinor(m['amountMinor'] ?? 0), style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.success)),
                                  subtitle: Text('${m['method']} • ${m['paymentDate']} • ${m['receiptNumber'] ?? ''}', style: AppTypography.supporting),
                                ),
                              );
                            }),
                          const SizedBox(height: AppSpacing.xl),
                          AppSectionHeader(
                            title: 'Penalty History (${penalties.length})',
                            actionLabel: s.viewAll,
                            onAction: () => context.push('/payments/penalties'),
                          ),
                          if (penalties.isEmpty)
                            Card(child: Padding(padding: const EdgeInsets.all(AppSpacing.md), child: Text(s.noData, style: AppTypography.supporting)))
                          else
                            ...penalties.take(5).map((pen) {
                              final m = Map<String, dynamic>.from(pen as Map);
                              return Card(
                                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: ListTile(
                                  title: Text('Penalty: ${MoneyFormat.formatMinor(m['amountMinor'] ?? 0)}', style: AppTypography.cardHeading),
                                  subtitle: Text('${m['penaltyDate']} • ${m['method']}', style: AppTypography.supporting),
                                  trailing: StatusBadge.fromStatus((m['status'] ?? '').toString()),
                                ),
                              );
                            }),
                        ],
                      ),
                    ),
                  ),
                ),
    );
  }
}

class _MiniMetric extends StatelessWidget {
  final String label;
  final String value;
  final Color color;
  const _MiniMetric(this.label, this.value, this.color);

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppTypography.supporting),
        const SizedBox(height: 2),
        Text(value, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: color), overflow: TextOverflow.ellipsis),
      ],
    );
  }
}
