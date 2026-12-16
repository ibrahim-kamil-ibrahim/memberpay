import { describe, expect, it, vi } from 'vitest';
import { penaltyAmountForDay, planPenalties } from '../src/services/penaltyService';
import { nextOccurrenceDate } from '../src/services/scheduleService';

describe('MembaPay v2 — Tiered penalty rules & grace extension', () => {
  const tieredRule = {
    id: 'rule-tiered',
    name: 'Default Tiered Daily',
    method: 'CUSTOM_RULE' as const,
    enabled: true,
    isDefault: true,
    gracePeriodDays: 0,
    maxPenaltyMinor: null,
    penaltyStartDate: null,
    frequency: 'DAILY' as const,
    params: {
      rules: [
        { fromDay: 1, toDay: 5, amountMinor: '1000' },
        { fromDay: 6, toDay: null, amountMinor: '2000' },
      ],
      defaultAmountMinor: '2000',
    },
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    version: 1,
  };

  it('calculates days 1-5 = 10 ETB (1000n) and day 6+ = 20 ETB (2000n)', () => {
    for (let d = 1; d <= 5; d++) {
      expect(penaltyAmountForDay(tieredRule, d)).toBe(1000n);
    }
    expect(penaltyAmountForDay(tieredRule, 6)).toBe(2000n);
    expect(penaltyAmountForDay(tieredRule, 10)).toBe(2000n);
  });

  it('pauses penalties during active graceUntil and resumes at next day after graceUntil', () => {
    // Due Nov 1. Days 1..3 charged on Nov 1, Nov 2, Nov 3.
    const existingDays = new Set(['2026-11-01', '2026-11-02', '2026-11-03']);

    // While today <= graceUntil (Nov 6), 0 new penalties are planned.
    const duringGrace = planPenalties({
      rule: tieredRule,
      dueDate: '2026-11-01',
      today: '2026-11-06',
      scheduleGraceDays: 0,
      alreadyCharged: 3000n,
      existingDays,
      graceUntil: '2026-11-06',
      gracePausedDays: 2,
      graceResumeMode: 'resume',
    });
    expect(duringGrace).toHaveLength(0);

    // On Nov 7 (today > graceUntil), resume mode charges Day 4 (1000n) on Nov 7.
    const afterGraceResume = planPenalties({
      rule: tieredRule,
      dueDate: '2026-11-01',
      today: '2026-11-07',
      scheduleGraceDays: 0,
      alreadyCharged: 3000n,
      existingDays,
      graceUntil: '2026-11-06',
      gracePausedDays: 2,
      graceResumeMode: 'resume',
    });
    expect(afterGraceResume).toHaveLength(1);
    expect(afterGraceResume[0].day).toBe(4);
    expect(afterGraceResume[0].amountMinor).toBe(1000n);

    // Restart mode starts from day 1 after graceUntil.
    const afterGraceRestart = planPenalties({
      rule: tieredRule,
      dueDate: '2026-11-01',
      today: '2026-11-07',
      scheduleGraceDays: 0,
      alreadyCharged: 3000n,
      existingDays,
      graceUntil: '2026-11-06',
      gracePausedDays: 2,
      graceResumeMode: 'restart',
    });
    expect(afterGraceRestart).toHaveLength(1);
    expect(afterGraceRestart[0].day).toBe(1);
    expect(afterGraceRestart[0].amountMinor).toBe(1000n);
  });

  it('never creates duplicate penalties for already-charged days', () => {
    const first = planPenalties({
      rule: tieredRule,
      dueDate: '2026-11-01',
      today: '2026-11-04',
      scheduleGraceDays: 0,
      alreadyCharged: 0n,
      existingDays: new Set(),
    });
    expect(first).toHaveLength(3);

    const chargedSet = new Set(first.map((p) => p.penaltyDate));
    const rerun = planPenalties({
      rule: tieredRule,
      dueDate: '2026-11-01',
      today: '2026-11-04',
      scheduleGraceDays: 0,
      alreadyCharged: 3000n,
      existingDays: chargedSet,
    });
    expect(rerun).toHaveLength(0);
  });
});

describe('MembaPay v2 — Periodic schedules (1, 4, 6 months)', () => {
  it('advances MONTHLY schedules by intervalMonths (1, 4, 6)', () => {
    expect(nextOccurrenceDate('2026-01-15', 'MONTHLY', null, 1)).toBe('2026-02-15');
    expect(nextOccurrenceDate('2026-01-15', 'MONTHLY', null, 4)).toBe('2026-05-15');
    expect(nextOccurrenceDate('2026-01-15', 'MONTHLY', null, 6)).toBe('2026-07-15');
  });
});

describe('MembaPay v2 — Nullable member default amount & overdue SMS stop conditions', () => {
  it('allows creating a member with null defaultAmountMinor', async () => {
    const prismaMod = await import('../src/db/prisma');
    const createSpy = vi.spyOn(prismaMod.prisma.member, 'create').mockResolvedValue({
      id: '11111111-1111-1111-1111-111111111111',
      memberNumber: 'MBP-000010',
      fullName: 'Abebe Bikila',
      phoneNumber: '+251911223344',
      alternativePhoneNumber: null,
      address: null,
      registeredAt: new Date('2026-11-30T00:00:00.000Z'),
      defaultAmountMinor: null,
      creditMinor: 0n,
      preferredLanguage: 'om',
      status: 'ACTIVE',
      notes: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    const findUniqueSpy = vi.spyOn(prismaMod.prisma.member, 'findUnique').mockResolvedValue({
      id: '11111111-1111-1111-1111-111111111111',
      memberNumber: 'MBP-000010',
      fullName: 'Abebe Bikila',
      phoneNumber: '+251911223344',
      alternativePhoneNumber: null,
      address: null,
      registeredAt: new Date('2026-11-30T00:00:00.000Z'),
      defaultAmountMinor: null,
      creditMinor: 0n,
      preferredLanguage: 'om',
      status: 'ACTIVE',
      notes: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    const queryRawSpy = vi.spyOn(prismaMod.prisma, '$queryRaw').mockResolvedValue([]);
    const findFirstSpy = vi.spyOn(prismaMod.prisma.member, 'findFirst').mockResolvedValue(null);
    const auditSpy = vi.spyOn(prismaMod.prisma.auditLog, 'create').mockResolvedValue({} as never);
    const idsMod = await import('../src/lib/ids');
    const seqSpy = vi.spyOn(idsMod, 'nextMemberNumber').mockResolvedValue('MBP-000010');

    vi.spyOn(prismaMod, 'withTransaction').mockImplementation(async (fn) => fn(prismaMod.prisma as never));

    const { createMember } = await import('../src/services/memberService');
    const dto = await createMember(
      { fullName: 'Abebe Bikila', phoneNumber: '0911223344', defaultAmountMinor: null },
      { adminId: 'admin-1' },
    );
    expect(dto.defaultAmountMinor).toBeNull();
    expect(dto.preferredLanguage).toBe('om');

    // Rejects duplicate phone number
    findFirstSpy.mockResolvedValueOnce({
      id: 'existing-member',
      memberNumber: 'MBR-0009',
      fullName: 'Existing Member',
    } as never);
    await expect(
      createMember({ fullName: 'Duplicate Phone', phoneNumber: '0911223344', defaultAmountMinor: null }, { adminId: 'admin-1' }),
    ).rejects.toThrow('This phone number is already used by Existing Member (MBR-0009)');

    createSpy.mockRestore();
    findUniqueSpy.mockRestore();
    findFirstSpy.mockRestore();
    queryRawSpy.mockRestore();
    auditSpy.mockRestore();
    seqSpy.mockRestore();
  });

  it('skips overdue SMS when graceUntil is active or occurrence is paid', async () => {
    const prismaMod = await import('../src/db/prisma');
    const settingsMod = await import('../src/services/settingsService');

    vi.spyOn(settingsMod, 'getReminders').mockResolvedValue({
      enabled: true,
      dueReminderDaysBefore: [1],
      dueTodayReminder: true,
      overdueReminderEnabled: true,
      overdueReminderIntervalDays: 1,
      overdueReminderHour: 9,
      overdueMaxReminders: null,
      overdueReminderDaysAfter: [1, 2],
      penaltyNotificationEnabled: true,
      confirmationSmsEnabled: true,
      scheduleChangeSmsEnabled: false,
      quietHoursStart: 21,
      quietHoursEnd: 7,
    });

    vi.spyOn(prismaMod.prisma.scheduleOccurrence, 'findMany').mockResolvedValue([
      {
        id: 'occ-grace',
        scheduleId: 'sched-1',
        memberId: 'mem-1',
        dueDate: new Date('2026-11-25T00:00:00.000Z'),
        amountMinor: 50000n,
        paidMinor: 0n,
        penaltyMinor: 0n,
        waivedMinor: 0n,
        penaltyPaidMinor: 0n,
        status: 'OPEN',
        schedule: { gracePeriodDays: 0, status: 'ACTIVE' },
        member: { phoneNumber: '+251911223344', status: 'ACTIVE', fullName: 'Chaltu' },
      },
    ] as never);

    vi.spyOn(prismaMod.prisma.scheduleOccurrence, 'findUnique').mockResolvedValue({
      id: 'occ-grace',
      status: 'OPEN',
      dueDate: new Date('2026-11-25T00:00:00.000Z'),
      graceUntil: new Date('2026-12-05T00:00:00.000Z'), // active grace
      reminderCount: 0,
      markedOverdueAt: null,
    } as never);

    const { runOverdueSmsScan } = await import('../src/jobs/handlers');
    const res = await runOverdueSmsScan('2026-11-30');
    expect(res.queued).toBe(0);
  });
});
