import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common_widgets.dart';
import 'sms_repository.dart';

class SmsTemplatesScreen extends StatefulWidget {
  const SmsTemplatesScreen({super.key});

  @override
  State<SmsTemplatesScreen> createState() => _SmsTemplatesScreenState();
}

class _SmsTemplatesScreenState extends State<SmsTemplatesScreen> {
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _templates = [];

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
      final list = await sl<SmsRepository>().listTemplates();
      setState(() => _templates = list);
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _editTemplate(Map<String, dynamic> t) async {
    final ctrl = TextEditingController(text: (t['body'] ?? '').toString());
    final saved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${t['name']} (${t['language'].toString().toUpperCase()})', style: AppTypography.sectionHeading),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(controller: ctrl, maxLines: 5, decoration: const InputDecoration(labelText: 'Template Body')),
              const SizedBox(height: AppSpacing.compact),
              const Text(
                'Placeholders: {member_name}, {amount}, {due_date}, {penalty_amount}, {outstanding_amount}, {receipt_number}',
                style: AppTypography.supporting,
              ),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            onPressed: () async {
              await sl<SmsRepository>().updateTemplate(t['id'].toString(), body: ctrl.text.trim());
              if (ctx.mounted) Navigator.pop(ctx, true);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (saved == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    return Scaffold(
      appBar: AppBar(title: Text(s.smsTemplates)),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: _loading
              ? const LoadingStateView()
              : _error != null
                  ? ErrorStateView(message: _error!, retryLabel: s.retry, onRetry: _load)
                  : _templates.isEmpty
                      ? EmptyStateView(icon: Icons.description_outlined, title: s.noData)
                      : RefreshIndicator(
                          onRefresh: _load,
                          child: ListView.builder(
                            padding: const EdgeInsets.all(AppSpacing.lg),
                            itemCount: _templates.length,
                            itemBuilder: (context, idx) {
                              final t = _templates[idx];
                              final lang = (t['language'] ?? '').toString().toUpperCase();
                              return Card(
                                margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                                child: ListTile(
                                  contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 8),
                                  title: Row(
                                    children: [
                                      Expanded(child: Text(t['name'].toString(), style: AppTypography.cardHeading)),
                                      StatusBadge(label: lang, color: lang == 'OM' ? AppColors.primaryBlue : AppColors.primaryNavy),
                                    ],
                                  ),
                                  subtitle: Padding(
                                    padding: const EdgeInsets.only(top: 6),
                                    child: Text((t['body'] ?? '').toString(), maxLines: 3, overflow: TextOverflow.ellipsis, style: AppTypography.supporting),
                                  ),
                                  trailing: IconButton(
                                    tooltip: 'Edit template',
                                    icon: const Icon(Icons.edit_outlined, color: AppColors.primaryBlue),
                                    onPressed: () => _editTemplate(t),
                                  ),
                                ),
                              );
                            },
                          ),
                        ),
        ),
      ),
    );
  }
}
