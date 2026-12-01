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
  List<Map<String, dynamic>> _members = [];
  String? _memberId;
  String _method = 'CASH';
  bool _sendSms = true;
  bool _loading = true;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _loadMembers();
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
    } catch (_) {} finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic>? get _selectedMember {
    if (_memberId == null) return null;
    for (final m in _members) {
      if (m['id'].toString() == _memberId) return m;
    }
    return null;
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false) || _memberId == null) return;
    final minor = MoneyFormat.toMinorString(_amountCtrl.text);
    if (minor == null) return;

    setState(() => _saving = true);
    try {
      final result = await sl<PaymentsRepository>().recordPayment({
        'memberId': _memberId,
        'amountMinor': minor,
        'method': _method,
        'idempotencyKey': 'mob-${DateTime.now().microsecondsSinceEpoch}',
        'sendConfirmationSms': _sendSms,
        if (_notesCtrl.text.trim().isNotEmpty) 'notes': _notesCtrl.text.trim(),
      });
      final receipt = result['payment']?['receiptNumber']?.toString() ?? '';
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(receipt.isNotEmpty ? 'Payment recorded • Receipt $receipt' : 'Payment recorded successfully'),
            backgroundColor: AppColors.success,
          ),
        );
        context.pop(true);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final selected = _selectedMember;
    final outstandingMinor = BigInt.tryParse((selected?['balance']?['totalOutstanding'] ?? '0').toString()) ?? BigInt.zero;
    final enteredMinor = BigInt.tryParse(MoneyFormat.toMinorString(_amountCtrl.text) ?? '0') ?? BigInt.zero;
    final remainingMinor = outstandingMinor - enteredMinor;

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
                                        onChanged: (v) => setState(() => _memberId = v),
                                      ),
                                      if (selected != null) ...[
                                        const SizedBox(height: AppSpacing.compact),
                                        Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Text('Outstanding Balance', style: AppTypography.supporting),
                                            Text(
                                              MoneyFormat.formatMinor(outstandingMinor),
                                              style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.warning),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: AppSpacing.lg),
                              const AppSectionHeader(title: 'Payment Amount'),
                              Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(AppSpacing.md),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      TextFormField(
                                        controller: _amountCtrl,
                                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                        style: AppTypography.financialAmount,
                                        decoration: const InputDecoration(
                                          labelText: 'Amount Received',
                                          suffixText: 'ETB',
                                          prefixIcon: Icon(Icons.payments_outlined),
                                        ),
                                        onChanged: (_) => setState(() {}),
                                        validator: (v) => MoneyFormat.toMinorString(v ?? '') == null ? 'Enter valid positive amount' : null,
                                      ),
                                      if (enteredMinor > BigInt.zero) ...[
                                        const SizedBox(height: AppSpacing.compact),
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
