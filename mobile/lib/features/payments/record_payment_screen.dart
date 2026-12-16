import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import '../members/members_cubit.dart';
import 'payments_repository.dart';

class RecordPaymentScreen extends StatefulWidget {
  final String? initialMemberId;
  const RecordPaymentScreen({super.key, this.initialMemberId});

  @override
  State<RecordPaymentScreen> createState() => _RecordPaymentScreenState();
}

class _RecordPaymentScreenState extends State<RecordPaymentScreen> {
  final _formKey = GlobalKey<FormState>();
  final _amountCtrl = TextEditingController();
  final _notesCtrl = TextEditingController();
  final _customMethodCtrl = TextEditingController();
  final _referenceCtrl = TextEditingController();
  List<Map<String, dynamic>> _members = [];
  String? _memberId;
  String _method = 'CASH';
  String _allocationMode = 'OLDEST';
  List<Map<String, dynamic>> _openOccurrences = [];
  final Set<String> _selectedOccurrenceIds = {};
  bool _loadingOccurrences = false;
  bool _sendSms = true;
  bool _loading = true;
  bool _saving = false;

  // Schedule-based amount selection
  List<Map<String, dynamic>> _memberSchedules = [];
  final List<_SchedulePayment> _schedulePayments = [];

  @override
  void initState() {
    super.initState();
    _loadMembers();
    _schedulePayments.add(_SchedulePayment()); // Start with one schedule payment row
  }

  Future<void> _loadMembers() async {
    try {
      final data = await sl<MembersRepository>().listMembers(status: 'ACTIVE', pageSize: 200);
      final list = (data['items'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
      setState(() {
        _members = list;
        _memberId = (widget.initialMemberId != null && widget.initialMemberId!.isNotEmpty)
            ? widget.initialMemberId
            : (list.isNotEmpty ? list.first['id'].toString() : null);
      });
      if (_allocationMode == 'MANUAL') _loadOccurrences();
      if (_memberId != null) _loadMemberSchedules();
    } catch (_) {} finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadMemberSchedules() async {
    if (_memberId == null) return;
    try {
      final data = await sl<PaymentsRepository>().listSchedules(memberId: _memberId!, status: 'ACTIVE');
      final list = (data as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
      if (mounted) setState(() => _memberSchedules = list);
    } catch (_) {
      if (mounted) setState(() => _memberSchedules = []);
    }
  }

  /// Loads the member's open installments for manual allocation selection.
  Future<void> _loadOccurrences() async {
    if (_memberId == null) return;
    setState(() {
      _loadingOccurrences = true;
      _selectedOccurrenceIds.clear();
    });
    try {
      final items = await sl<PaymentsRepository>().listOccurrencesForPayment(_memberId!);
      setState(() {
        _openOccurrences = items
            .where((o) => o['status'] == 'OPEN' || o['status'] == 'PARTIALLY_PAID')
            .toList();
      });
    } catch (_) {
      if (mounted) setState(() => _openOccurrences = []);
    } finally {
      if (mounted) setState(() => _loadingOccurrences = false);
    }
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _notesCtrl.dispose();
    _customMethodCtrl.dispose();
    _referenceCtrl.dispose();
    for (final sp in _schedulePayments) {
      sp.amountCtrl.dispose();
      sp.scheduleCtrl.dispose();
    }
    super.dispose();
  }

  Map<String, dynamic>? get _selectedMember {
    if (_memberId == null) return null;
    for (final m in _members) {
      if (m['id'].toString() == _memberId) return m;
    }
    return null;
  }

  bool get _needsCustomName => _method == 'OTHER';

  /// Adds a new schedule payment row (for "Add More" feature).
  void _addSchedulePayment() {
    setState(() => _schedulePayments.add(_SchedulePayment()));
  }

  /// Removes a schedule payment row.
  void _removeSchedulePayment(int index) {
    if (_schedulePayments.length <= 1) return; // Keep at least one
    setState(() {
      _schedulePayments[index].dispose();
      _schedulePayments.removeAt(index);
    });
  }

  /// Called when a schedule is selected in a row - fills the amount from the schedule's next due.
  void _onScheduleSelected(int index, String? scheduleId) {
    if (scheduleId == null) return;
    final schedule = _memberSchedules.firstWhere(
      (s) => s['id'].toString() == scheduleId,
      orElse: () => <String, dynamic>{},
    );
    if (schedule.isEmpty) return;
    final amountMinor = BigInt.tryParse(schedule['defaultAmountMinor']?.toString() ?? '0') ?? BigInt.zero;
    if (amountMinor > BigInt.zero) {
      _schedulePayments[index].amountCtrl.text = MoneyFormat.formatMinor(amountMinor);
      setState(() {}); // Refresh to show updated amount
    }
  }

  BigInt get _totalScheduleAmount {
    BigInt total = BigInt.zero;
    for (final sp in _schedulePayments) {
      final minor = MoneyFormat.toMinorString(sp.amountCtrl.text);
      if (minor != null) total += BigInt.parse(minor);
    }
    return total;
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false) || _memberId == null) return;
    
    // Validate all schedule payment rows have amounts
    for (int i = 0; i < _schedulePayments.length; i++) {
      final minor = MoneyFormat.toMinorString(_schedulePayments[i].amountCtrl.text);
      if (minor == null) {
        final s = AppStrings.of(context.read<LocaleCubit>().state);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('${s.dueAmount} ${i + 1}: ${s.requiredField}'), backgroundColor: AppColors.danger),
        );
        return;
      }
    }
    
    if (_needsCustomName && _customMethodCtrl.text.trim().isEmpty) {
      final s = AppStrings.of(context.read<LocaleCubit>().state);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(s.requiredField), backgroundColor: AppColors.danger),
      );
      return;
    }
    if (_allocationMode == 'MANUAL' && _selectedOccurrenceIds.isEmpty) {
      final s = AppStrings.of(context.read<LocaleCubit>().state);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(s.selectInstallments), backgroundColor: AppColors.danger),
      );
      return;
    }

    setState(() => _saving = true);
    try {
      // If there are multiple schedule payments, we need to record them separately
      // For now, combine into one payment with the total amount
      final totalMinor = _totalScheduleAmount.toString();
      
      final result = await sl<PaymentsRepository>().recordPayment({
        'memberId': _memberId,
        'amountMinor': totalMinor,
        'method': _method,
        if (_needsCustomName) 'methodCustom': _customMethodCtrl.text.trim(),
        if (_referenceCtrl.text.trim().isNotEmpty) 'transactionReference': _referenceCtrl.text.trim(),
        'allocationMode': _allocationMode,
        if (_allocationMode == 'MANUAL') 'occurrenceIds': _selectedOccurrenceIds.toList(),
        'idempotencyKey': 'mob-${DateTime.now().microsecondsSinceEpoch}',
        'sendConfirmationSms': _sendSms,
        if (_notesCtrl.text.trim().isNotEmpty) 'notes': _notesCtrl.text.trim(),
      });
      final payment = result['payment'] as Map<String, dynamic>?;
      final type = payment?['type']?.toString();
      final creditMinor = BigInt.tryParse(result['creditMinor']?.toString() ?? '0') ?? BigInt.zero;
      final receipt = payment?['receiptNumber']?.toString() ?? '';
      if (mounted) {
        await _showResultDialog(type: type, creditMinor: creditMinor, receipt: receipt);
        if (mounted) context.pop(true);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  /// Shows the server-computed payment type and any credit created.
  Future<void> _showResultDialog({String? type, required BigInt creditMinor, required String receipt}) async {
    final s = AppStrings.of(context.read<LocaleCubit>().state);
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.paymentRecorded),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (receipt.isNotEmpty) Text('${s.receiptLabel}: $receipt'),
            const SizedBox(height: AppSpacing.sm),
            Text('${s.paymentType}: ${type ?? '—'}'),
            if (creditMinor > BigInt.zero) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(
                '${s.creditAdded}: ${MoneyFormat.formatMinor(creditMinor)}',
                style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.success),
              ),
            ],
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.done)),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final selected = _selectedMember;
    final outstandingMinor = BigInt.tryParse((selected?['balance']?['totalOutstanding'] ?? '0').toString()) ?? BigInt.zero;
    final remainingMinor = outstandingMinor - _totalScheduleAmount;

    return Scaffold(
      appBar: AppBar(title: Text(s.recordPayment)),
      body: _loading
          ? const LoadingStateView()
          : _members.isEmpty
              ? EmptyStateView(icon: Icons.people_outline, title: s.noMembersFound)
              : SafeArea(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 640),
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.all(AppSpacing.lg),
                        child: Form(
                          key: _formKey,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              const AppSectionHeader(title: 'Member'),
                              Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(AppSpacing.md),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      DropdownButtonFormField<String>(
                                        initialValue: _memberId,
                                        decoration: const InputDecoration(
                                          labelText: 'Select Member',
                                          prefixIcon: Icon(Icons.person_outline),
                                        ),
                                        items: _members
                                            .map((m) => DropdownMenuItem(
                                                  value: m['id'].toString(),
                                                  child: Text('${m['fullName']} (${m['memberNumber']})'),
                                                ))
                                            .toList(),
                                        onChanged: (v) {
                                          setState(() {
                                            _memberId = v;
                                            if (_allocationMode == 'MANUAL') _loadOccurrences();
                                            _loadMemberSchedules();
                                          });
                                        },
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: AppSpacing.lg),
                              AppSectionHeader(title: s.schedulePaymentSummary),
                              Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(AppSpacing.md),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      // Schedule payment rows
                                      ...List.generate(_schedulePayments.length, (index) {
                                        final sp = _schedulePayments[index];
                                        return Padding(
                                          padding: EdgeInsets.only(bottom: index == _schedulePayments.length - 1 ? 0 : AppSpacing.md),
                                          child: Row(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Expanded(
                                                flex: 3,
                                                child: DropdownButtonFormField<String>(
                                                  initialValue: sp.selectedScheduleId?.isNotEmpty == true ? sp.selectedScheduleId : null,
                                                  decoration: InputDecoration(
                                                    labelText: '${s.selectSchedule} ${index + 1}',
                                                    prefixIcon: const Icon(Icons.event_repeat_outlined),
                                                  ),
                                                  isExpanded: true,
                                                  items: [
                                                    DropdownMenuItem<String>(
                                                      value: '',
                                                      child: Text(s.selectSchedule),
                                                    ),
                                                    ..._memberSchedules.map((sch) => DropdownMenuItem<String>(
                                                          value: sch['id'].toString(),
                                                          child: Text('${sch['name'] ?? ''} (${sch['frequency'] ?? ''})'),
                                                        )),
                                                  ],
                                                  onChanged: (v) => setState(() {
                                                    sp.selectedScheduleId = v?.isNotEmpty == true ? v : null;
                                                    if (v?.isNotEmpty == true) _onScheduleSelected(index, v);
                                                  }),
                                                  validator: (v) {
                                                    if (v == null || v.isEmpty) return s.requiredField;
                                                    return null;
                                                  },
                                                ),
                                              ),
                                              const SizedBox(width: AppSpacing.sm),
                                              Expanded(
                                                flex: 2,
                                                child: TextFormField(
                                                  controller: sp.amountCtrl,
                                                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                                  style: AppTypography.financialAmount,
                                                  decoration: InputDecoration(
                                                    labelText: s.dueAmount,
                                                    suffixText: 'ETB',
                                                    prefixIcon: const Icon(Icons.payments_outlined),
                                                  ),
                                                  onChanged: (_) => setState(() {}),
                                                  validator: (v) => MoneyFormat.toMinorString(v ?? '') == null ? s.requiredField : null,
                                                ),
                                              ),
                                              if (_schedulePayments.length > 1)
                                                IconButton(
                                                  icon: const Icon(Icons.remove_circle_outline, color: AppColors.danger),
                                                  tooltip: s.removeSchedule,
                                                  onPressed: () => _removeSchedulePayment(index),
                                                ),
                                            ],
                                          ),
                                        );
                                      }),
                                      const SizedBox(height: AppSpacing.sm),
                                      // Add More button
                                      Align(
                                        alignment: Alignment.centerLeft,
                                        child: OutlinedButton.icon(
                                          icon: const Icon(Icons.add_circle_outline, size: 18),
                                          label: Text(s.addMore),
                                          onPressed: _addSchedulePayment,
                                        ),
                                      ),
                                      const SizedBox(height: AppSpacing.md),
                                      // Total summary
                                      Container(
                                        padding: const EdgeInsets.all(AppSpacing.sm),
                                        decoration: BoxDecoration(
                                          color: AppColors.primaryNavy.withValues(alpha: 0.05),
                                          borderRadius: BorderRadius.circular(AppRadius.sm),
                                        ),
                                        child: Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Text(s.totalAmount, style: AppTypography.cardHeading.copyWith(color: AppColors.primaryNavy)),
                                            Text(
                                              MoneyFormat.formatMinor(_totalScheduleAmount),
                                              style: AppTypography.cardHeading.copyWith(color: AppColors.success),
                                            ),
                                          ],
                                        ),
                                      ),
                                      if (_totalScheduleAmount > BigInt.zero) ...[
                                        const SizedBox(height: AppSpacing.xs),
                                        Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Text(
                                              remainingMinor >= BigInt.zero ? 'Remaining after payment' : 'Credit balance added',
                                              style: AppTypography.supporting,
                                            ),
                                            Text(
                                              MoneyFormat.formatMinor(remainingMinor.abs()),
                                              style: TextStyle(
                                                fontWeight: FontWeight.w700,
                                                color: remainingMinor <= BigInt.zero ? AppColors.success : AppColors.textPrimary,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: AppSpacing.lg),
                              const AppSectionHeader(title: 'Payment Method'),
                              GridView.count(
                                crossAxisCount: 2,
                                shrinkWrap: true,
                                physics: const NeverScrollableScrollPhysics(),
                                mainAxisSpacing: AppSpacing.sm,
                                crossAxisSpacing: AppSpacing.sm,
                                childAspectRatio: 2.8,
                                children: [
                                  ('CASH', 'Cash', Icons.money),
                                  ('BANK_TRANSFER', 'Bank Transfer', Icons.account_balance_outlined),
                                  ('MOBILE_MONEY', 'Mobile Money', Icons.phone_android_outlined),
                                  ('OTHER', 'Other', Icons.more_horiz),
                                ].map((item) {
                                  final (val, label, icon) = item;
                                  final selectedMethod = _method == val;
                                  return Card(
                                    color: selectedMethod ? AppColors.primaryBlue.withValues(alpha: 0.08) : AppColors.surface,
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(AppRadius.md),
                                      side: BorderSide(
                                        color: selectedMethod ? AppColors.primaryBlue : AppColors.border,
                                        width: selectedMethod ? 1.5 : 1,
                                      ),
                                    ),
                                    child: InkWell(
                                      borderRadius: BorderRadius.circular(AppRadius.md),
                                      onTap: () => setState(() => _method = val),
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.compact),
                                        child: Row(
                                          children: [
                                            Icon(icon, size: 18, color: selectedMethod ? AppColors.primaryBlue : AppColors.textSecondary),
                                            const SizedBox(width: AppSpacing.sm),
                                            Expanded(
                                              child: Text(
                                                label,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  fontWeight: selectedMethod ? FontWeight.w600 : FontWeight.w500,
                                                  color: selectedMethod ? AppColors.primaryNavy : AppColors.textPrimary,
                                                ),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  );
                                }).toList(),
                              ),
                              const SizedBox(height: AppSpacing.lg),
                              const AppSectionHeader(title: 'Allocation'),
                              Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(AppSpacing.md),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      SegmentedButton<String>(
                                        segments: [
                                          ButtonSegment(value: 'OLDEST', label: Text(s.oldestFirst)),
                                          ButtonSegment(value: 'MANUAL', label: Text(s.selectManually)),
                                          ButtonSegment(value: 'CREDIT', label: Text(s.holdAsCredit)),
                                        ],
                                        selected: {_allocationMode},
                                        onSelectionChanged: (v) {
                                          setState(() => _allocationMode = v.first);
                                          if (v.first == 'MANUAL') _loadOccurrences();
                                        },
                                      ),
                                      if (_allocationMode == 'CREDIT') ...[
                                        const SizedBox(height: AppSpacing.sm),
                                        Text(s.creditModeHint, style: AppTypography.supporting),
                                      ],
                                      if (_allocationMode == 'MANUAL') ...[
                                        const SizedBox(height: AppSpacing.sm),
                                        if (_loadingOccurrences)
                                          const Center(child: Padding(
                                            padding: EdgeInsets.all(AppSpacing.sm),
                                            child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                                          ))
                                        else if (_openOccurrences.isEmpty)
                                          Text(s.noData, style: AppTypography.supporting)
                                        else ...[
                                          Text(s.selectInstallments, style: AppTypography.supporting),
                                          const SizedBox(height: AppSpacing.xs),
                                          ..._openOccurrences.map((o) {
                                            final id = o['id'].toString();
                                            final checked = _selectedOccurrenceIds.contains(id);
                                            return CheckboxListTile(
                                              dense: true,
                                              contentPadding: EdgeInsets.zero,
                                              value: checked,
                                              title: Text(
                                                '${o['dueDate'] ?? ''} • ${MoneyFormat.formatMinor(BigInt.tryParse(o['amountMinor']?.toString() ?? '0') ?? BigInt.zero)}',
                                              ),
                                              subtitle: o['member'] != null
                                                  ? Text(o['member']['fullName']?.toString() ?? '', style: AppTypography.supporting)
                                                  : null,
                                              onChanged: (v) => setState(() {
                                                if (v == true) {
                                                  _selectedOccurrenceIds.add(id);
                                                } else {
                                                  _selectedOccurrenceIds.remove(id);
                                                }
                                              }),
                                            );
                                          }),
                                        ],
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: AppSpacing.lg),
                              if (_needsCustomName) ...[
                                const AppSectionHeader(title: 'Other Method'),
                                Card(
                                  child: Padding(
                                    padding: const EdgeInsets.all(AppSpacing.md),
                                    child: Column(
                                      children: [
                                        TextFormField(
                                          controller: _customMethodCtrl,
                                          decoration: InputDecoration(
                                            labelText: s.customMethodName,
                                            hintText: s.otherMethodHint,
                                            prefixIcon: const Icon(Icons.edit_outlined),
                                          ),
                                          validator: (v) => _needsCustomName && (v == null || v.trim().isEmpty)
                                              ? s.requiredField
                                              : null,
                                        ),
                                        const SizedBox(height: AppSpacing.sm),
                                        TextFormField(
                                          controller: _referenceCtrl,
                                          decoration: InputDecoration(
                                            labelText: s.transactionReference,
                                            prefixIcon: const Icon(Icons.confirmation_number_outlined),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                const SizedBox(height: AppSpacing.lg),
                              ],
                              const AppSectionHeader(title: 'Additional Details'),
                              Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(AppSpacing.md),
                                  child: Column(
                                    children: [
                                      TextFormField(
                                        controller: _notesCtrl,
                                        maxLines: 2,
                                        decoration: const InputDecoration(
                                          labelText: 'Notes (Optional)',
                                          prefixIcon: Icon(Icons.notes_outlined),
                                        ),
                                      ),
                                      const SizedBox(height: AppSpacing.sm),
                                      SwitchListTile(
                                        contentPadding: EdgeInsets.zero,
                                        value: _sendSms,
                                        title: const Text('Send confirmation SMS'),
                                        onChanged: (v) => setState(() => _sendSms = v),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: AppSpacing.xl),
                              AppPrimaryButton(
                                label: s.recordPayment,
                                icon: Icons.check_circle_outline,
                                loading: _saving,
                                onPressed: _submit,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
    );
  }
}

// Helper class for schedule payment rows
class _SchedulePayment {
  final TextEditingController amountCtrl = TextEditingController();
  final TextEditingController scheduleCtrl = TextEditingController();
  String? selectedScheduleId;

  void dispose() {
    amountCtrl.dispose();
    scheduleCtrl.dispose();
  }
}
