import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common_widgets.dart';
import '../members/members_cubit.dart';
import 'sms_repository.dart';

class SmsCenterScreen extends StatefulWidget {
  const SmsCenterScreen({super.key});

  @override
  State<SmsCenterScreen> createState() => _SmsCenterScreenState();
}

class _SmsCenterScreenState extends State<SmsCenterScreen> {
  final _msgCtrl = TextEditingController();
  bool _allActive = true;
  String? _selectedMemberId;
  List<Map<String, dynamic>> _members = [];
  List<Map<String, dynamic>> _logs = [];
  bool _loading = true;
  bool _sending = false;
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
      final res = await Future.wait([
        sl<SmsRepository>().listLogs(),
        sl<MembersRepository>().listMembers(status: 'ACTIVE', pageSize: 100),
      ]);
      final logs = res[0] as List<Map<String, dynamic>>;
      final memData = res[1] as Map<String, dynamic>;
      final members = (memData['items'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
      setState(() {
        _logs = logs;
        _members = members;
        if (_selectedMemberId == null && members.isNotEmpty) {
          _selectedMemberId = members.first['id'].toString();
        }
      });
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _send() async {
    final text = _msgCtrl.text.trim();
    if (text.isEmpty) return;

    if (_allActive) {
      final ok = await showConfirmDialog(
        context,
        title: 'Send Bulk SMS',
        message: 'Send this message to all ${_members.length} active members?',
        confirmLabel: 'Send',
      );
      if (!ok) return;
    }

    setState(() => _sending = true);
    try {
      final res = await sl<SmsRepository>().sendManualSms({
        'allActive': _allActive,
        if (!_allActive && _selectedMemberId != null) 'memberIds': [_selectedMemberId],
        'message': text,
      });
      _msgCtrl.clear();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Queued: ${res['queued']} • Skipped: ${res['skipped']}'), backgroundColor: AppColors.success),
        );
      }
      _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  void dispose() {
    _msgCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    return Scaffold(
      appBar: AppBar(
        title: Text(s.smsCenter),
        actions: [
          IconButton(
            icon: const Icon(Icons.description_outlined),
            tooltip: s.smsTemplates,
            onPressed: () => context.push('/sms/templates'),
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
                          AppSectionHeader(title: s.sendSms),
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(AppSpacing.md),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  SwitchListTile(
                                    contentPadding: EdgeInsets.zero,
                                    value: _allActive,
                                    title: Text('All active members (${_members.length})', style: AppTypography.cardHeading),
                                    onChanged: (v) => setState(() => _allActive = v),
                                  ),
                                  if (!_allActive && _members.isNotEmpty) ...[
                                    const SizedBox(height: AppSpacing.sm),
                                    DropdownButtonFormField<String>(
                                      initialValue: _selectedMemberId,
                                      decoration: const InputDecoration(labelText: 'Select Member', prefixIcon: Icon(Icons.person_outline)),
                                      items: _members
                                          .map((m) => DropdownMenuItem(value: m['id'].toString(), child: Text(m['fullName'].toString())))
                                          .toList(),
                                      onChanged: (v) => setState(() => _selectedMemberId = v),
                                    ),
                                  ],
                                  const SizedBox(height: AppSpacing.md),
                                  TextField(
                                    controller: _msgCtrl,
                                    maxLines: 4,
                                    onChanged: (_) => setState(() {}),
                                    decoration: const InputDecoration(
                                      labelText: 'Message (Afaan Oromoo or English)',
                                      alignLabelWithHint: true,
                                    ),
                                  ),
                                  const SizedBox(height: AppSpacing.xs),
                                  Align(
                                    alignment: Alignment.centerRight,
                                    child: Text('${_msgCtrl.text.length}/1000 chars', style: AppTypography.supporting),
                                  ),
                                  const SizedBox(height: AppSpacing.md),
                                  AppPrimaryButton(
                                    label: s.sendSms,
                                    icon: Icons.send_rounded,
                                    loading: _sending,
                                    onPressed: _msgCtrl.text.trim().isEmpty ? null : _send,
                                  ),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: AppSpacing.xl),
                          AppSectionHeader(
                            title: 'SMS Logs (${_logs.length})',
                            actionLabel: s.smsTemplates,
                            onAction: () => context.push('/sms/templates'),
                          ),
                          if (_logs.isEmpty)
                            EmptyStateView(icon: Icons.sms_outlined, title: s.noData)
                          else
                            ..._logs.take(30).map((log) {
                              return Card(
                                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: ListTile(
                                  contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
                                  title: Text('${log['recipient']} • ${log['messageType']}', style: AppTypography.cardHeading),
                                  subtitle: Padding(
                                    padding: const EdgeInsets.only(top: 2),
                                    child: Text((log['message'] ?? '').toString(), maxLines: 2, overflow: TextOverflow.ellipsis, style: AppTypography.supporting),
                                  ),
                                  trailing: StatusBadge.fromStatus((log['status'] ?? 'PENDING').toString()),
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
