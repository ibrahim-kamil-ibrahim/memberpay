import type { CalendarDate } from '../lib/dates';

export interface MemberBalance {
  principalOutstanding: bigint;
  penaltyOutstanding: bigint;
  penaltyApplied: bigint;
  penaltyWaived: bigint;
  creditMinor: bigint;
  principalPaid: bigint;
  expectedTotal: bigint;
  overduePrincipal: bigint;
  overdueCount: bigint;
  /** principal + penalties - credit, clamped at zero for display */
  totalOutstanding: bigint;
  /** exact arithmetic result, may be negative when credit exceeds charges */
  rawBalance: bigint;
  nextDueDate: CalendarDate | null;
}

export interface ScheduleBalance {
  scheduleId: string;
  status: string;
  dueDate: CalendarDate;
  nextDueDate: CalendarDate | null;
  openCount: bigint;
  principalOutstanding: bigint;
  paid: bigint;
  expected: bigint;
  penaltyOutstanding: bigint;
  penaltyApplied: bigint;
  penaltyWaived: bigint;
  overdueCount: bigint;
  overduePrincipal: bigint;
  totalOutstanding: bigint;
}
