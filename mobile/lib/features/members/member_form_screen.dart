import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common_widgets.dart';
import 'members_cubit.dart';

class MemberFormScreen extends StatefulWidget {
  final String? memberId;
  const MemberFormScreen({super.key, this.memberId});

  @override
  State<MemberFormScreen> createState() => _MemberFormScreenState();
}

class _MemberFormScreenState extends State<MemberFormScreen> {
  final _formKey = GlobalKey<FormState>();
  final _nameCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  final _notesCtrl = TextEditingController();
  String _status = 'ACTIVE';
  String _preferredLanguage = 'om';
  bool _loading = false;
  bool _saving = false;

  bool get isEdit => widget.memberId != null;

  @override
  void initState() {
    super.initState();
    if (isEdit) _loadExisting();
  }

  Future<void> _loadExisting() async {
    setState(() => _loading = true);
    try {
      final m = await sl<MembersRepository>().getMember(widget.memberId!);
      _nameCtrl.text = (m['fullName'] ?? '').toString();
      _phoneCtrl.text = (m['phoneNumber'] ?? '').toString();
      _notesCtrl.text = (m['notes'] ?? '').toString();
      _status = (m['status'] ?? 'ACTIVE').toString();
      _preferredLanguage = (m['preferredLanguage'] ?? 'om').toString();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), backgroundColor: AppColors.danger));
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _phoneCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  String? _validatePhone(String? value, {bool required = true}) {
    final v = (value ?? '').trim().replaceAll(RegExp(r'[\s\-]'), '');
    if (v.isEmpty) return required ? 'Phone number is required' : null;
    if (!RegExp(r'^(\+?251|0)(9|7)\d{8}$').hasMatch(v)) {
      return 'Use 09xxxxxxxx, 07xxxxxxxx, or +251 format';
    }
    return null;
  }

  Future<void> _save() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;

    setState(() => _saving = true);
    try {
      // defaultAmountMinor, alternativePhoneNumber and address are intentionally
      // omitted: the API treats an absent value as "no change" on update, so any
      // previously stored value is preserved rather than wiped.
      final payload = {
        'fullName': _nameCtrl.text.trim(),
        'phoneNumber': _phoneCtrl.text.trim(),
        'preferredLanguage': _preferredLanguage,
        'status': _status,
        if (_notesCtrl.text.trim().isNotEmpty) 'notes': _notesCtrl.text.trim(),
      };
      if (isEdit) {
        await sl<MembersRepository>().updateMember(widget.memberId!, payload);
      } else {
        await sl<MembersRepository>().createMember(payload);
      }
      if (mounted) context.pop(true);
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
    return Scaffold(
      appBar: AppBar(title: Text(isEdit ? s.editMember : s.addMember)),
      body: _loading
          ? const LoadingStateView()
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
                          const AppSectionHeader(title: 'Personal Information'),
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(AppSpacing.md),
                              child: Column(
                                children: [
                                  TextFormField(
                                    controller: _nameCtrl,
                                    decoration: InputDecoration(
                                      labelText: s.fullName,
                                      prefixIcon: const Icon(Icons.person_outline),
                                    ),
                                    validator: (v) => (v == null || v.trim().length < 2) ? 'Full name is required' : null,
                                  ),
                                  const SizedBox(height: AppSpacing.md),
                                  TextFormField(
                                    controller: _phoneCtrl,
                                    keyboardType: TextInputType.phone,
                                    decoration: InputDecoration(
                                      labelText: s.phoneNumber,
                                      hintText: '0911223344 or +251911223344',
                                      prefixIcon: const Icon(Icons.phone_outlined),
                                    ),
                                    validator: (v) => _validatePhone(v, required: true),
                                  ),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: AppSpacing.lg),
                          const AppSectionHeader(title: 'Member Settings'),
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(AppSpacing.md),
                              child: Column(
                                children: [
                                  DropdownButtonFormField<String>(
                                    initialValue: _preferredLanguage,
                                    decoration: InputDecoration(
                                      labelText: s.preferredLanguage,
                                      prefixIcon: const Icon(Icons.sms_outlined),
                                    ),
                                    items: const [
                                      DropdownMenuItem(value: 'om', child: Text('Afaan Oromoo')),
                                      DropdownMenuItem(value: 'en', child: Text('English')),
                                    ],
                                    onChanged: (v) => setState(() => _preferredLanguage = v ?? 'om'),
                                  ),
                                  const SizedBox(height: AppSpacing.md),
                                  DropdownButtonFormField<String>(
                                    initialValue: _status,
                                    decoration: const InputDecoration(
                                      labelText: 'Member Status',
                                      prefixIcon: Icon(Icons.verified_user_outlined),
                                    ),
                                    items: [
                                      const DropdownMenuItem(value: 'ACTIVE', child: Text('ACTIVE')),
                                      const DropdownMenuItem(value: 'INACTIVE', child: Text('INACTIVE')),
                                      if (isEdit || _status == 'ARCHIVED')
                                        const DropdownMenuItem(value: 'ARCHIVED', child: Text('ARCHIVED')),
                                    ],
                                    onChanged: (v) => setState(() => _status = v ?? 'ACTIVE'),
                                  ),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: AppSpacing.lg),
                          const AppSectionHeader(title: 'Additional Information'),
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(AppSpacing.md),
                              child: TextFormField(
                                controller: _notesCtrl,
                                maxLines: 3,
                                decoration: const InputDecoration(
                                  labelText: 'Notes',
                                  prefixIcon: Icon(Icons.notes_outlined),
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(height: AppSpacing.xl),
                          Row(
                            children: [
                              Expanded(
                                child: AppSecondaryButton(
                                  label: s.cancel,
                                  onPressed: () => context.pop(false),
                                ),
                              ),
                              const SizedBox(width: AppSpacing.compact),
                              Expanded(
                                flex: 2,
                                child: AppPrimaryButton(
                                  label: s.save,
                                  loading: _saving,
                                  onPressed: _save,
                                ),
                              ),
                            ],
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
