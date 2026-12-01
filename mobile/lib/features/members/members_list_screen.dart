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

class MembersListScreen extends StatefulWidget {
  const MembersListScreen({super.key});

  @override
  State<MembersListScreen> createState() => _MembersListScreenState();
}

class _MembersListScreenState extends State<MembersListScreen> {
  final _searchCtrl = TextEditingController();
  String _status = 'ALL';

  @override
  void initState() {
    super.initState();
    context.read<MembersCubit>().load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  /// Confirms and deletes a member, falling back to Archive when the API
  /// refuses the hard delete (409), then refreshes the list.
  Future<void> _confirmDelete(BuildContext ctx, Map<String, dynamic> m) async {
    final outcome = await confirmDeleteMember(
      ctx,
      members: sl<MembersRepository>(),
      payments: sl<PaymentsRepository>(),
      memberId: m['id'].toString(),
      memberName: (m['fullName'] ?? 'this member').toString(),
    );
    if (!ctx.mounted) return;
    if (outcome == DeleteOutcome.deleted || outcome == DeleteOutcome.archived) {
      await ctx.read<MembersCubit>().load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    final state = context.watch<MembersCubit>().state;
    final total = state is MembersLoaded ? state.total : null;

    return Scaffold(
      appBar: AppBar(
        title: Row(
          children: [
            Text(s.members),
            if (total != null) ...[
              const SizedBox(width: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 2),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text('$total', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              ),
            ],
          ],
        ),
        actions: [
          IconButton(
            tooltip: s.addMember,
            icon: const Icon(Icons.person_add_alt_1_rounded),
            onPressed: () async {
              final created = await context.push<bool>('/members/add');
              if (created == true && context.mounted) {
                context.read<MembersCubit>().load();
              }
            },
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        backgroundColor: AppColors.primaryBlue,
        foregroundColor: Colors.white,
        onPressed: () async {
          final created = await context.push<bool>('/members/add');
          if (created == true && context.mounted) {
            context.read<MembersCubit>().load();
          }
        },
        icon: const Icon(Icons.person_add_alt_1),
        label: Text(s.addMember),
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: ResponsiveLayout.maxContentWidth(context)),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                child: TextField(
                  controller: _searchCtrl,
                  decoration: InputDecoration(
                    hintText: s.searchMembers,
                    prefixIcon: const Icon(Icons.search_rounded),
                    suffixIcon: _searchCtrl.text.isNotEmpty
                        ? IconButton(
                            tooltip: 'Clear search',
                            icon: const Icon(Icons.clear),
                            onPressed: () {
                              _searchCtrl.clear();
                              setState(() {});
                              context.read<MembersCubit>().load(search: '');
                            },
                          )
                        : null,
                  ),
                  onChanged: (_) => setState(() {}),
                  onSubmitted: (v) => context.read<MembersCubit>().load(search: v.trim()),
                ),
              ),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.xs),
                child: Row(
                  children: ['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED'].map((st) {
                    final selected = _status == st;
                    return Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: FilterChip(
                        label: Text(st),
                        selected: selected,
                        selectedColor: AppColors.primaryBlue.withValues(alpha: 0.14),
                        checkmarkColor: AppColors.primaryBlue,
                        labelStyle: TextStyle(
                          fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                          color: selected ? AppColors.primaryNavy : AppColors.textSecondary,
                        ),
                        onSelected: (_) {
                          setState(() => _status = st);
                          context.read<MembersCubit>().load(status: st);
                        },
                      ),
                    );
                  }).toList(),
                ),
              ),
              Expanded(
                child: BlocBuilder<MembersCubit, MembersState>(
                  builder: (context, state) {
                    if (state is MembersLoading) return const LoadingStateView();
                    if (state is MembersError) {
                      return ErrorStateView(
                        message: state.message,
                        retryLabel: s.retry,
                        onRetry: () => context.read<MembersCubit>().load(),
                      );
                    }
                    final loaded = state as MembersLoaded;
                    if (loaded.items.isEmpty) {
                      return EmptyStateView(
                        icon: Icons.people_outline_rounded,
                        title: loaded.search.isNotEmpty ? 'No matching members' : s.noMembersFound,
                        action: loaded.search.isEmpty
                            ? SizedBox(
                                width: 200,
                                child: AppPrimaryButton(
                                  label: s.addMember,
                                  icon: Icons.person_add,
                                  onPressed: () async {
                                    final created = await context.push<bool>('/members/add');
                                    if (created == true && context.mounted) {
                                      context.read<MembersCubit>().load();
                                    }
                                  },
                                ),
                              )
                            : null,
                      );
                    }
                    return RefreshIndicator(
                      onRefresh: () => context.read<MembersCubit>().load(),
                      child: ListView.builder(
                        padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 96),
                        itemCount: loaded.items.length,
                        itemBuilder: (context, idx) {
                          final m = loaded.items[idx];
                          final bal = m['balance'] as Map<String, dynamic>?;
                          return Card(
                            margin: const EdgeInsets.only(bottom: AppSpacing.compact),
                            child: ListTile(
                              contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
                              leading: AppMemberAvatar(name: (m['fullName'] ?? '?').toString()),
                              title: Text((m['fullName'] ?? '').toString(), style: AppTypography.cardHeading),
                              subtitle: Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Text('${m['memberNumber'] ?? ''} • ${m['phoneNumber'] ?? ''}', style: AppTypography.supporting),
                              ),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    crossAxisAlignment: CrossAxisAlignment.end,
                                    children: [
                                      StatusBadge.fromStatus((m['status'] ?? 'ACTIVE').toString()),
                                      const SizedBox(height: 4),
                                      Text(
                                        bal != null && (bal['totalOutstanding'] ?? '0').toString() != '0'
                                            ? MoneyFormat.formatMinor(bal['totalOutstanding'])
                                            : (m['defaultAmountMinor'] != null
                                                ? MoneyFormat.formatMinor(m['defaultAmountMinor'])
                                                : s.notSet),
                                        style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppColors.textPrimary),
                                      ),
                                    ],
                                  ),
                                  PopupMenuButton<String>(
                                    tooltip: 'Member actions',
                                    padding: EdgeInsets.zero,
                                    icon: const Icon(Icons.more_vert_rounded, size: 20),
                                    onSelected: (v) async {
                                      if (v == 'edit') {
                                        final updated = await context.push<bool>('/members/${m['id']}/edit');
                                        if (updated == true && context.mounted) {
                                          context.read<MembersCubit>().load();
                                        }
                                      } else if (v == 'delete') {
                                        await _confirmDelete(context, m);
                                      }
                                    },
                                    itemBuilder: (_) => [
                                      PopupMenuItem(value: 'edit', child: Text(s.editMember)),
                                      const PopupMenuItem(
                                        value: 'delete',
                                        child: Text('Delete', style: TextStyle(color: AppColors.danger)),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                              onTap: () async {
                                await context.push('/members/${m['id']}');
                                if (context.mounted) context.read<MembersCubit>().load();
                              },
                            ),
                          );
                        },
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
