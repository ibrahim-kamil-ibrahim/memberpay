import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/token_storage.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common_widgets.dart';
import '../auth/auth_cubit.dart';
import 'settings_repository.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  bool _bioEnabled = false;

  @override
  void initState() {
    super.initState();
    sl<TokenStorage>().isBiometricEnabled().then((v) {
      if (mounted) setState(() => _bioEnabled = v);
    });
  }

  Future<void> _smsProviderDialog() async {
    final repo = sl<SettingsRepository>();
    final current = await repo.getSmsProvider();
    if (!mounted) return;
    final providerCtrl = TextEditingController(text: (current['provider'] ?? 'console').toString());
    final endpointCtrl = TextEditingController(text: (current['endpoint'] ?? '').toString());
    final senderCtrl = TextEditingController(text: (current['senderId'] ?? '').toString());
    final apiKeyCtrl = TextEditingController();

    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('SMS Provider Settings', style: AppTypography.sectionHeading),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(controller: providerCtrl, decoration: const InputDecoration(labelText: 'Provider (console / http)')),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: endpointCtrl, decoration: const InputDecoration(labelText: 'API Endpoint')),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: senderCtrl, decoration: const InputDecoration(labelText: 'Sender ID')),
              const SizedBox(height: AppSpacing.compact),
              TextField(controller: apiKeyCtrl, decoration: const InputDecoration(labelText: 'API Key (leave blank to keep)')),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () async {
              await repo.updateSmsProvider({
                'provider': providerCtrl.text.trim(),
                'endpoint': endpointCtrl.text.trim(),
                'senderId': senderCtrl.text.trim(),
                if (apiKeyCtrl.text.trim().isNotEmpty) 'apiKey': apiKeyCtrl.text.trim(),
              });
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.watch<LocaleCubit>().state;
    final s = AppStrings.of(lang);

    return Scaffold(
      appBar: AppBar(title: Text(s.settings)),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              const AppSectionHeader(title: 'Account'),
              Card(
                child: AppSettingsTile(
                  icon: Icons.person_outline,
                  title: s.adminProfile,
                  subtitle: 'Manage administrator details & password',
                  onTap: () => context.push('/settings/profile'),
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              const AppSectionHeader(title: 'Preferences & Security'),
              Card(
                child: Column(
                  children: [
                    AppSettingsTile(
                      icon: Icons.language,
                      iconColor: AppColors.primaryBlue,
                      title: s.language,
                      subtitle: lang == 'om' ? 'Afaan Oromoo' : 'English',
                      trailing: DropdownButton<String>(
                        value: lang,
                        underline: const SizedBox.shrink(),
                        items: const [
                          DropdownMenuItem(value: 'en', child: Text('English')),
                          DropdownMenuItem(value: 'om', child: Text('Afaan Oromoo')),
                        ],
                        onChanged: (v) {
                          if (v != null) context.read<LocaleCubit>().setLanguage(v);
                        },
                      ),
                    ),
                    const Divider(),
                    SwitchListTile(
                      contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 4),
                      secondary: Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: AppColors.success.withValues(alpha: 0.10),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(Icons.fingerprint, color: AppColors.success, size: 20),
                      ),
                      title: Text('Biometric App Lock', style: AppTypography.body.copyWith(fontWeight: FontWeight.w600)),
                      subtitle: const Text('Require fingerprint or face unlock', style: AppTypography.supporting),
                      value: _bioEnabled,
                      onChanged: (v) async {
                        await sl<TokenStorage>().setBiometricEnabled(v);
                        setState(() => _bioEnabled = v);
                      },
                    ),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              const AppSectionHeader(title: 'Communication & Reports'),
              Card(
                child: Column(
                  children: [
                    AppSettingsTile(
                      icon: Icons.sms_outlined,
                      iconColor: AppColors.info,
                      title: 'SMS Provider Configuration',
                      subtitle: 'Configure HTTP gateway & sender ID',
                      onTap: _smsProviderDialog,
                    ),
                    const Divider(),
                    AppSettingsTile(
                      icon: Icons.bar_chart_rounded,
                      iconColor: AppColors.primaryNavy,
                      title: s.reports,
                      subtitle: 'Financial summaries, PDF & Excel exports',
                      onTap: () => context.push('/reports'),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.xl),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(
                  foregroundColor: AppColors.danger,
                  side: BorderSide(color: AppColors.danger.withValues(alpha: 0.4)),
                  minimumSize: const Size.fromHeight(50),
                ),
                icon: const Icon(Icons.logout),
                label: Text(s.logout),
                onPressed: () async {
                  final ok = await showConfirmDialog(
                    context,
                    title: s.logout,
                    message: 'Are you sure you want to sign out?',
                    confirmLabel: s.logout,
                    destructive: true,
                  );
                  if (ok && context.mounted) {
                    context.read<AuthCubit>().logout();
                  }
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}
