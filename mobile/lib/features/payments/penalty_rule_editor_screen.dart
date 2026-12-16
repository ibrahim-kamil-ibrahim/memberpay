import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/money_format.dart';
import '../../shared/widgets/common_widgets.dart';
import 'payments_repository.dart';

/// Full create/edit editor for a penalty rule: lifecycle actions, method
/// specific params (incl. a CUSTOM_RULE tier editor) and a server-side
/// preview. Pops with `true` when the caller should refresh its data.
class PenaltyRuleEditorScreen extends StatefulWidget {
  final String? ruleId; // null = create mode, non-null = edit mode
  const PenaltyRuleEditorScreen({super.key, this.ruleId});

  @override
  State<PenaltyRuleEditorScreen> createState() => _PenaltyRuleEditorScreenState();
}

/// One CUSTOM_RULE tier row. `fromDay` is never edited directly — it is
/// derived from the previous tier's `toDay` (+1), with the first tier at 1.
class _Tier {
  final toDayCtrl = TextEditingController();
  final amountCtrl = TextEditingController();

  void dispose() {
    toDayCtrl.dispose();
    amountCtrl.dispose();
  }
}

class _PenaltyRuleEditorScreenState extends State<PenaltyRuleEditorScreen> {
  final _formKey = GlobalKey<FormState>();
  final _nameCtrl = TextEditingController();
  final _graceCtrl = TextEditingController(text: '0');
  final _maxPenaltyCtrl = TextEditingController();
  final _notesCtrl = TextEditingController();
  final _dailyAmountCtrl = TextEditingController();
  final _stepAmountCtrl = TextEditingController();
  final _oneTimeAmountCtrl = TextEditingController();

  String _method = 'FIXED_DAILY';
  String _frequency = 'DAILY';
  bool _enabled = true;
  List<_Tier> _tiers = [_Tier()];

  Map<String, dynamic>? _rule; // loaded rule (edit mode only)
  Map<String, dynamic>? _preview;
  bool _loading = false;
  String? _loadError;
  bool _saving = false;
  bool _previewing = false;

  bool get _isEdit => widget.ruleId != null;
  bool get _archived => _rule != null && _rule!['deletedAt'] != null;

  @override
  void initState() {
    super.initState();
    if (_isEdit) _loadRule();
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _graceCtrl.dispose();
    _maxPenaltyCtrl.dispose();
    _notesCtrl.dispose();
    _dailyAmountCtrl.dispose();
    _stepAmountCtrl.dispose();
    _oneTimeAmountCtrl.dispose();
    for (final t in _tiers) {
      t.dispose();
    }
    super.dispose();
  }

  AppStrings get _s => AppStrings.of(context.read<LocaleCubit>().state);

  // ---------------------------------------------------------------- loading

  Future<void> _loadRule() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      final rule = await sl<PaymentsRepository>().getPenaltyRule(widget.ruleId!);
      _prefill(rule);
      if (!mounted) return;
      setState(() => _rule = rule);
    } on ApiException catch (e) {
      if (mounted) setState(() => _loadError = e.message);
    } catch (e) {
      if (mounted) setState(() => _loadError = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _prefill(Map<String, dynamic> rule) {
    _nameCtrl.text = (rule['name'] ?? '').toString();
    _method = (rule['method'] ?? 'FIXED_DAILY').toString();
    _frequency = (rule['frequency'] ?? 'DAILY').toString();
    _graceCtrl.text = '${rule['gracePeriodDays'] ?? 0}';
    _enabled = rule['enabled'] == true;
    final maxMinor = rule['maxPenaltyMinor'];
    _maxPenaltyCtrl.text = maxMinor == null ? '' : _minorToEtb(maxMinor.toString());
    _notesCtrl.text = (rule['notes'] ?? '').toString();

    final params = (rule['params'] as Map?) ?? const {};
    _dailyAmountCtrl.text = _minorToEtb('${params['dailyAmountMinor'] ?? ''}');
    _stepAmountCtrl.text = _minorToEtb('${params['stepAmountMinor'] ?? ''}');
    _oneTimeAmountCtrl.text = _minorToEtb('${params['oneTimeAmountMinor'] ?? ''}');

    for (final t in _tiers) {
      t.dispose();
    }
    _tiers = [
      for (final r in (params['rules'] as List? ?? const []))
        _Tier()
          ..toDayCtrl.text = r['toDay']?.toString() ?? ''
          ..amountCtrl.text = _minorToEtb('${r['amountMinor'] ?? ''}'),
    ];
    if (_tiers.isEmpty) _tiers = [_Tier()];
  }

  // ------------------------------------------------------------ conversions

  /// ETB text -> minor-units string, or null when empty/invalid/non-positive.
  String? _etbToMinor(String input) {
    final t = input.trim();
    if (t.isEmpty) return null;
    final v = double.tryParse(t);
    if (v == null || v <= 0) return null;
    return (v * 100).round().toString();
  }

  String _minorToEtb(String minor) {
    final v = int.tryParse(minor);
    if (v == null) return '';
    final etb = v / 100;
    return etb == etb.roundToDouble() ? etb.toInt().toString() : etb.toString();
  }

  String _fmtDate(DateTime d) {
    final m = d.month.toString().padLeft(2, '0');
    final day = d.day.toString().padLeft(2, '0');
    return '${d.year}-$m-$day';
  }

  // ----------------------------------------------------------- tier editor

  /// fromDay of tier [index]: 1 for the first, previous toDay + 1 after that.
  int? _fromDayOf(int index) {
    if (index == 0) return 1;
    final prev = int.tryParse(_tiers[index - 1].toDayCtrl.text.trim());
    return prev == null ? null : prev + 1;
  }

  bool get _canAddTier =>
      _tiers.isNotEmpty && int.tryParse(_tiers.last.toDayCtrl.text.trim()) != null;

  void _addTier() {
    if (!_canAddTier) return;
    setState(() => _tiers.add(_Tier()));
  }

  bool _validateTiers() {
    if (_tiers.isEmpty) return false;
    for (var i = 0; i < _tiers.length; i++) {
      if (_etbToMinor(_tiers[i].amountCtrl.text) == null) return false;
      final to = int.tryParse(_tiers[i].toDayCtrl.text.trim());
      if (to != null) {
        final from = _fromDayOf(i);
        if (to < 1 || (from != null && to < from)) return false;
      }
    }
    return true;
  }

  // --------------------------------------------------------------- payload

  Map<String, dynamic> _buildParams() {
    switch (_method) {
      case 'FIXED_DAILY':
        return {'dailyAmountMinor': _etbToMinor(_dailyAmountCtrl.text) ?? '0'};
      case 'PROGRESSIVE_DAILY':
        return {'stepAmountMinor': _etbToMinor(_stepAmountCtrl.text) ?? '0'};
      case 'FIXED_ONE_TIME':
        return {'oneTimeAmountMinor': _etbToMinor(_oneTimeAmountCtrl.text) ?? '0'};
      case 'CUSTOM_RULE':
        return {
          'rules': [
            for (var i = 0; i < _tiers.length; i++)
              {
                'fromDay': _fromDayOf(i),
                'toDay': int.tryParse(_tiers[i].toDayCtrl.text.trim()),
                'amountMinor': _etbToMinor(_tiers[i].amountCtrl.text) ?? '0',
              },
          ],
        };
      default:
        return {};
    }
  }

  Map<String, dynamic> _buildPayload() {
    final payload = <String, dynamic>{
      'name': _nameCtrl.text.trim(),
      'method': _method,
      'enabled': _enabled,
      'gracePeriodDays': int.tryParse(_graceCtrl.text.trim()) ?? 0,
      'frequency': _frequency,
      'params': _buildParams(),
    };
    final maxMinor = _etbToMinor(_maxPenaltyCtrl.text);
    if (maxMinor != null) payload['maxPenaltyMinor'] = maxMinor;
    final notes = _notesCtrl.text.trim();
    if (notes.isNotEmpty) payload['notes'] = notes;
    return payload;
  }

  Map<String, dynamic> _buildPreviewPayload() {
    final now = DateTime.now();
    return {
      'name': _nameCtrl.text.trim(),
      'method': _method,
      'gracePeriodDays': int.tryParse(_graceCtrl.text.trim()) ?? 0,
      'frequency': _frequency,
      'params': _buildParams(),
      'dueDate': _fmtDate(now.subtract(const Duration(days: 7))),
      'today': _fmtDate(now),
    };
  }

  // --------------------------------------------------------------- actions

  void _showSnack(String message, {bool danger = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message), backgroundColor: danger ? AppColors.danger : AppColors.success),
    );
  }

  Future<bool> _confirm({
    required String title,
    required String message,
    required String confirmLabel,
  }) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title, style: AppTypography.cardHeading),
        content: Text(message, style: AppTypography.body),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(_s.cancel)),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(confirmLabel)),
        ],
      ),
    );
    return res == true;
  }

  Future<void> _save() async {
    final s = _s;
    if (!(_formKey.currentState?.validate() ?? false)) return;
    if (_method == 'CUSTOM_RULE' && !_validateTiers()) {
      _showSnack(s.requiredField, danger: true);
      return;
    }

    setState(() => _saving = true);
    try {
      final repo = sl<PaymentsRepository>();
      if (_isEdit) {
        await repo.updatePenaltyRule(widget.ruleId!, _buildPayload());
      } else {
        await repo.createPenaltyRule(_buildPayload());
      }
      _showSnack(s.ruleSaved);
      if (mounted) Navigator.pop(context, true);
    } on ApiException catch (e) {
      _showSnack(e.message, danger: true);
    } catch (e) {
      _showSnack(e.toString(), danger: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _runPreview() async {
    setState(() => _previewing = true);
    try {
      final res = await sl<PaymentsRepository>().previewPenaltyRule(_buildPreviewPayload());
      if (mounted) setState(() => _preview = res);
    } on ApiException catch (e) {
      _showSnack(e.message, danger: true);
    } catch (e) {
      _showSnack(e.toString(), danger: true);
    } finally {
      if (mounted) setState(() => _previewing = false);
    }
  }

  Future<void> _restore() async {
    try {
      await sl<PaymentsRepository>().restorePenaltyRule(widget.ruleId!);
      await _loadRule();
    } on ApiException catch (e) {
      _showSnack(e.message, danger: true);
    } catch (e) {
      _showSnack(e.toString(), danger: true);
    }
  }

  Future<void> _toggleEnabled() async {
    final s = _s;
    final target = !_enabled;
    if (target) {
      // Activating needs confirmation first.
      final ok = await _confirm(
        title: s.activateRule,
        message: s.activateRuleConfirm,
        confirmLabel: s.activateRule,
      );
      if (!ok) return;
    }
    try {
      await sl<PaymentsRepository>().setPenaltyRuleEnabled(widget.ruleId!, enabled: target);
      await _loadRule();
    } on ApiException catch (e) {
      _showSnack(e.message, danger: true);
    } catch (e) {
      _showSnack(e.toString(), danger: true);
    }
  }

  Future<void> _delete() async {
    final s = _s;
    final ok = await _confirm(
      title: s.deleteRule,
      message: s.deleteRuleConfirm,
      confirmLabel: s.deleteRule,
    );
    if (!ok) return;
    try {
      await sl<PaymentsRepository>().deletePenaltyRule(widget.ruleId!);
      if (mounted) Navigator.pop(context, true);
    } on ApiException catch (e) {
      // 422 = rule in use, the backend archives it instead.
      _showSnack(e.message, danger: true);
    } catch (e) {
      _showSnack(e.toString(), danger: true);
    }
  }

  // ---------------------------------------------------------------- labels

  String _methodLabel(AppStrings s, String method) {
    switch (method) {
      case 'NONE':
        return s.methodNone;
      case 'PROGRESSIVE_DAILY':
        return s.methodProgressive;
      case 'CUSTOM_RULE':
        return s.methodCustom;
      case 'FIXED_ONE_TIME':
        return s.methodOneTime;
      case 'FIXED_DAILY':
      default:
        return s.methodFixedDaily;
    }
  }

  String _frequencyLabel(AppStrings s, String frequency) {
    switch (frequency) {
      case 'WEEKLY':
        return s.frequencyWeekly;
      case 'ONCE':
        return s.frequencyOnce;
      case 'DAILY':
      default:
        return s.frequencyDaily;
    }
  }

  // ----------------------------------------------------------------- build

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);

    return Scaffold(
      appBar: AppBar(title: Text(_isEdit ? s.editRule : s.newRule)),
      body: _loading
          ? const LoadingStateView()
          : _loadError != null
              ? ErrorStateView(message: _loadError!, retryLabel: s.retry, onRetry: _loadRule)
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
                              if (_rule != null) ...[
                                _statusCard(s),
                                const SizedBox(height: AppSpacing.lg),
                              ],
                              AppSectionHeader(title: s.penaltyRules),
                              _basicDetailsCard(s),
                              const SizedBox(height: AppSpacing.lg),
                              AppSectionHeader(title: s.ruleMethod),
                              _methodParamsCard(s),
                              const SizedBox(height: AppSpacing.lg),
                              _previewControls(s),
                              if (_preview != null) ...[
                                const SizedBox(height: AppSpacing.lg),
                                AppSectionHeader(title: s.previewResult),
                                _previewResultCard(s, _preview!),
                              ],
                              const SizedBox(height: AppSpacing.xl),
                              AppPrimaryButton(
                                label: s.saveRule,
                                icon: Icons.save_outlined,
                                loading: _saving,
                                onPressed: _save,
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

  Widget _statusCard(AppStrings s) {
    final archived = _archived;
    final chipColor = archived
        ? AppColors.warning
        : _enabled
            ? AppColors.success
            : AppColors.textSecondary;
    final chipLabel = archived ? s.archived : (_enabled ? s.enabled : s.disabled);

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Chip(
              label: Text(chipLabel),
              backgroundColor: chipColor.withValues(alpha: 0.12),
              side: BorderSide(color: chipColor),
              labelStyle: TextStyle(color: chipColor, fontSize: 12, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: AppSpacing.compact),
            Text('${s.timesUsed}: ${_rule?['usageCount'] ?? 0}', style: AppTypography.supporting),
            const SizedBox(height: 2),
            Text('${s.assignedSchedules}: ${_rule?['scheduleCount'] ?? 0}', style: AppTypography.supporting),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.sm,
              runSpacing: AppSpacing.sm,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                if (archived)
                  OutlinedButton.icon(
                    onPressed: _restore,
                    icon: const Icon(Icons.restore, size: 18),
                    label: Text(s.restoreRule),
                  )
                else
                  OutlinedButton(
                    onPressed: _toggleEnabled,
                    child: Text(_enabled ? s.deactivateRule : s.activateRule),
                  ),
                TextButton(
                  onPressed: _delete,
                  child: Text(s.deleteRule, style: const TextStyle(color: AppColors.danger)),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _basicDetailsCard(AppStrings s) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextFormField(
              controller: _nameCtrl,
              decoration: InputDecoration(
                labelText: s.ruleName,
                prefixIcon: const Icon(Icons.rule_outlined),
              ),
              validator: (v) => (v == null || v.trim().length < 2) ? s.requiredField : null,
            ),
            const SizedBox(height: AppSpacing.compact),
            DropdownButtonFormField<String>(
              initialValue: _frequency,
              decoration: InputDecoration(labelText: s.frequency, prefixIcon: const Icon(Icons.schedule_outlined)),
              items: [
                DropdownMenuItem(value: 'DAILY', child: Text(_frequencyLabel(s, 'DAILY'))),
                DropdownMenuItem(value: 'WEEKLY', child: Text(_frequencyLabel(s, 'WEEKLY'))),
                DropdownMenuItem(value: 'ONCE', child: Text(_frequencyLabel(s, 'ONCE'))),
              ],
              onChanged: (v) => setState(() => _frequency = v ?? 'DAILY'),
            ),
            const SizedBox(height: AppSpacing.compact),
            TextFormField(
              controller: _graceCtrl,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(labelText: s.gracePeriodDays, prefixIcon: const Icon(Icons.hourglass_bottom_outlined)),
              validator: (v) {
                final n = int.tryParse((v ?? '').trim());
                return (n == null || n < 0 || n > 365) ? s.requiredField : null;
              },
            ),
            const SizedBox(height: AppSpacing.compact),
            TextFormField(
              controller: _maxPenaltyCtrl,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(labelText: s.maxPenalty, prefixIcon: const Icon(Icons.lock_outline)),
              validator: (v) {
                final t = (v ?? '').trim();
                if (t.isEmpty) return null; // optional
                return _etbToMinor(t) == null ? s.requiredField : null;
              },
            ),
            const SizedBox(height: AppSpacing.compact),
            TextFormField(
              controller: _notesCtrl,
              maxLines: 3,
              decoration: InputDecoration(labelText: s.notes, prefixIcon: const Icon(Icons.notes_outlined)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _methodParamsCard(AppStrings s) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            DropdownButtonFormField<String>(
              initialValue: _method,
              decoration: InputDecoration(labelText: s.ruleMethod, prefixIcon: const Icon(Icons.gavel_outlined)),
              items: [
                for (final m in const ['NONE', 'FIXED_DAILY', 'PROGRESSIVE_DAILY', 'CUSTOM_RULE', 'FIXED_ONE_TIME'])
                  DropdownMenuItem(value: m, child: Text(_methodLabel(s, m))),
              ],
              onChanged: (v) => setState(() {
                _method = v ?? 'FIXED_DAILY';
                if (_method == 'CUSTOM_RULE' && _tiers.isEmpty) _tiers = [_Tier()];
              }),
            ),
            const SizedBox(height: AppSpacing.compact),
            if (_method == 'FIXED_DAILY') _amountField(_dailyAmountCtrl, s.dailyAmount, s),
            if (_method == 'PROGRESSIVE_DAILY') _amountField(_stepAmountCtrl, s.stepAmount, s),
            if (_method == 'FIXED_ONE_TIME') _amountField(_oneTimeAmountCtrl, s.oneTimeAmount, s),
            if (_method == 'CUSTOM_RULE') _tierEditor(s),
          ],
        ),
      ),
    );
  }

  Widget _amountField(TextEditingController ctrl, String label, AppStrings s) {
    return TextFormField(
      controller: ctrl,
      keyboardType: const TextInputType.numberWithOptions(decimal: true),
      style: AppTypography.financialAmount,
      decoration: InputDecoration(labelText: label, prefixIcon: const Icon(Icons.payments_outlined)),
      validator: (v) => _etbToMinor(v ?? '') == null ? s.requiredField : null,
    );
  }

  Widget _tierEditor(AppStrings s) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(s.tiers, style: AppTypography.cardHeading),
        const SizedBox(height: AppSpacing.sm),
        for (var i = 0; i < _tiers.length; i++) ...[
          if (i > 0) const SizedBox(height: AppSpacing.sm),
          _tierRow(i, s),
        ],
        const SizedBox(height: AppSpacing.compact),
        AppSecondaryButton(
          label: s.addTier,
          icon: Icons.add,
          onPressed: _canAddTier ? _addTier : null,
        ),
      ],
    );
  }

  Widget _tierRow(int index, AppStrings s) {
    final tier = _tiers[index];
    final fromDay = _fromDayOf(index);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          flex: 2,
          child: InputDecorator(
            decoration: InputDecoration(labelText: s.fromDay),
            child: Text(fromDay?.toString() ?? '-', style: AppTypography.body),
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          flex: 2,
          child: TextFormField(
            controller: tier.toDayCtrl,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(labelText: s.toDay, hintText: s.openEndedTier),
            validator: (v) {
              final t = (v ?? '').trim();
              if (t.isEmpty) return null; // open-ended
              final to = int.tryParse(t);
              if (to == null || to < 1) return s.requiredField;
              if (fromDay != null && to < fromDay) return s.requiredField;
              return null;
            },
            onChanged: (_) => setState(() {}),
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          flex: 3,
          child: TextFormField(
            controller: tier.amountCtrl,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(labelText: s.amountETB),
            validator: (v) => _etbToMinor(v ?? '') == null ? s.requiredField : null,
          ),
        ),
        if (index > 0)
          SizedBox(
            height: 56,
            child: Center(
              child: IconButton(
                padding: EdgeInsets.zero,
                tooltip: s.deleteRule,
                onPressed: () => setState(() => _tiers.removeAt(index)),
                icon: const Icon(Icons.close, size: 20, color: AppColors.danger),
              ),
            ),
          ),
      ],
    );
  }

  Widget _previewControls(AppStrings s) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.previewHint, style: AppTypography.supporting),
            const SizedBox(height: AppSpacing.compact),
            AppSecondaryButton(
              label: s.preview,
              icon: Icons.visibility_outlined,
              onPressed: _previewing ? null : _runPreview,
            ),
          ],
        ),
      ),
    );
  }

  Widget _previewResultCard(AppStrings s, Map<String, dynamic> r) {
    final planned = (r['planned'] as List? ?? const []).cast<Map<String, dynamic>>();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _kv(s.overdue, '${r['overdueDays'] ?? 0} ${s.daysOverdue}'),
            _kv(s.gracePeriodDays, '${r['graceDays'] ?? 0}'),
            _kv(s.penaltyCharged, MoneyFormat.formatMinor(r['alreadyChargedMinor'] ?? 0)),
            const Divider(height: AppSpacing.lg),
            if (planned.isEmpty)
              Text(s.noData, style: AppTypography.supporting)
            else
              for (final p in planned) _plannedRow(p),
            const Divider(height: AppSpacing.lg),
            _kv(s.total, '${r['totalText'] ?? ''}'),
          ],
        ),
      ),
    );
  }

  Widget _plannedRow(Map<String, dynamic> p) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          Container(
            width: 30,
            height: 30,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: AppColors.primaryBlue.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: Text(
              '${p['day'] ?? ''}',
              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppColors.primaryBlue),
            ),
          ),
          const SizedBox(width: AppSpacing.compact),
          Expanded(
            child: Text('${p['penaltyDate'] ?? ''}', style: AppTypography.supporting),
          ),
          Text(
            '${p['amountText'] ?? ''}',
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: AppColors.textPrimary),
          ),
        ],
      ),
    );
  }

  Widget _kv(String label, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Expanded(child: Text(label, style: AppTypography.supporting)),
          Text(value, style: AppTypography.body),
        ],
      ),
    );
  }
}
