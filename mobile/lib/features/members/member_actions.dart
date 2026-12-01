import 'package:flutter/material.dart';

import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common_widgets.dart';
import '../payments/payments_repository.dart';
import 'members_cubit.dart';

/// Result of [confirmDeleteMember] so the caller knows what to refresh.
enum DeleteOutcome {
  /// The member row was permanently removed.
  deleted,

  /// The member could not be deleted and was archived instead.
  archived,

  /// The administrator dismissed a dialog; nothing changed.
  cancelled,

  /// The operation failed; the reason was shown to the administrator.
  failed,
}

/// Confirms and performs member deletion, recovering gracefully when the API
/// refuses with HTTP 409.
///
/// The backend only hard-deletes members with zero payments, schedules,
/// penalties and SMS logs. When that rule blocks the delete, the administrator
/// is offered Archive instead; if active/paused schedules then block archiving,
/// they are offered to cancel those schedules first. Recorded payments are
/// never touched by this flow.
Future<DeleteOutcome> confirmDeleteMember(
  BuildContext context, {
  required MembersRepository members,
  required PaymentsRepository payments,
  required String memberId,
  required String memberName,
}) async {
  // 1) Confirm the destructive action.
  final confirmed = await showConfirmDialog(
    context,
    title: 'Delete Member',
    message:
        'Permanently delete $memberName? This cannot be undone. Members with '
        'payments, schedules, penalties or SMS history cannot be deleted — '
        'archive them instead.',
    destructive: true,
    confirmLabel: 'Delete',
  );
  if (!confirmed || !context.mounted) return DeleteOutcome.cancelled;

  // 2) Attempt the hard delete.
  try {
    await members.deleteMember(memberId);
    if (context.mounted) _snack(context, 'Member deleted', AppColors.success);
    return DeleteOutcome.deleted;
  } catch (e) {
    if (!context.mounted) return DeleteOutcome.failed;
    final isBlocked = e is ApiException && e.statusCode == 409;
    if (!isBlocked) {
      _snack(context, e.toString(), AppColors.danger);
      return DeleteOutcome.failed;
    }
  }

  if (!context.mounted) return DeleteOutcome.cancelled;

  // 3) 409 — the member has records, so offer Archive instead of dead-ending.
  final archive = await showConfirmDialog(
    context,
    title: 'Cannot delete $memberName',
    message:
        'This member has payments, schedules, penalties or SMS history, so '
        'the record cannot be permanently deleted.\n\n'
        'Archive it instead? Financial history is preserved and the member '
        'can be restored at any time.',
    confirmLabel: 'Archive',
  );
  if (!archive || !context.mounted) return DeleteOutcome.cancelled;

  return _archiveMember(
    context,
    members: members,
    payments: payments,
    memberId: memberId,
    memberName: memberName,
  );
}

/// Archives [memberId], offering to cancel active/paused schedules first when
/// the backend refuses because of them.
Future<DeleteOutcome> _archiveMember(
  BuildContext context, {
  required MembersRepository members,
  required PaymentsRepository payments,
  required String memberId,
  required String memberName,
}) async {
  try {
    await members.archiveMember(memberId);
    if (context.mounted) {
      _snack(context, '$memberName archived • history preserved', AppColors.success);
    }
    return DeleteOutcome.archived;
  } catch (e) {
    if (!context.mounted) return DeleteOutcome.failed;
    if (e is! ApiException || e.statusCode != 409) {
      _snack(context, e.toString(), AppColors.danger);
      return DeleteOutcome.failed;
    }

    // Archiving is blocked by active/paused schedules — offer to cancel them.
    List<Map<String, dynamic>> blocking;
    try {
      final schedules = await payments.listSchedules(memberId: memberId);
      blocking = schedules
          .where((s) => const ['ACTIVE', 'PAUSED'].contains((s['status'] ?? '').toString()))
          .toList();
    } catch (_) {
      if (context.mounted) _snack(context, e.message, AppColors.danger);
      return DeleteOutcome.failed;
    }
    if (!context.mounted) return DeleteOutcome.failed;

    if (blocking.isEmpty) {
      // Some other conflict: surface the server's explanation verbatim.
      _snack(context, e.message, AppColors.danger);
      return DeleteOutcome.failed;
    }

    final proceed = await showConfirmDialog(
      context,
      title: 'Cancel schedules first',
      message:
          '$memberName has ${blocking.length} active or paused schedule(s) '
          'which must be cancelled before archiving.\n\n'
          'Cancel them and archive? Payments already recorded are not affected.',
      confirmLabel: 'Cancel & archive',
    );
    if (!proceed || !context.mounted) return DeleteOutcome.cancelled;

    try {
      for (final schedule in blocking) {
        await payments.scheduleAction(
          schedule['id'].toString(),
          'cancel',
          reason: 'Member archived',
        );
      }
      await members.archiveMember(memberId);
      if (context.mounted) {
        _snack(
          context,
          '${blocking.length} schedule(s) cancelled • $memberName archived',
          AppColors.success,
        );
      }
      return DeleteOutcome.archived;
    } catch (e2) {
      if (context.mounted) _snack(context, e2.toString(), AppColors.danger);
      return DeleteOutcome.failed;
    }
  }
}

void _snack(BuildContext context, String message, Color color) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text(message), backgroundColor: color),
  );
}
