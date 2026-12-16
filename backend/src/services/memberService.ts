import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { normalisePhone } from '../lib/phone';
import { nextMemberNumber } from '../lib/ids';
import { toCalendarDate, todayIn, CalendarDate } from '../lib/dates';
import { recordAudit } from './auditService';
import { getMemberBalance, getMemberBalances } from './balanceService';
import type { MemberBalance } from './types';
import type { MemberStatus, Prisma } from '@prisma/client';

export interface ListMembersQuery {
  search?: string;
  status?: MemberStatus | 'ALL';
  page?: number;
  pageSize?: number;
  sortBy?: 'fullName' | 'memberNumber' | 'registeredAt' | 'status';
  sortDir?: 'asc' | 'desc';
}

export interface MemberDto {
  id: string;
  memberNumber: string;
  fullName: string;
  phoneNumber: string;
  alternativePhoneNumber: string | null;
  address: string | null;
  registeredAt: string;
  defaultAmountMinor: string | null;
  creditMinor: string;
  preferredLanguage: string;
  status: MemberStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  balance?: {
    principalOutstanding: string;
    penaltyOutstanding: string;
    penaltyApplied: string;
    penaltyWaived: string;
    creditMinor: string;
    totalOutstanding: string;
    principalPaid: string;
    expectedTotal: string;
    overduePrincipal: string;
    overdueCount: number;
    nextDueDate: CalendarDate | null;
  };
}

function baseWhere(query: ListMembersQuery): Prisma.MemberWhereInput {
  const where: Prisma.MemberWhereInput = {};
  if (query.status && query.status !== 'ALL') where.status = query.status;
  if (query.search?.trim()) {
    const term = query.search.trim();
    where.OR = [
      { fullName: { contains: term, mode: 'insensitive' } },
      { memberNumber: { contains: term, mode: 'insensitive' } },
      { phoneNumber: { contains: term.replace(/\D/g, '') || term } },
      { alternativePhoneNumber: { contains: term.replace(/\D/g, '') || term } },
    ];
  }
  return where;
}

function toDto(member: {
  id: string;
  memberNumber: string;
  fullName: string;
  phoneNumber: string;
  alternativePhoneNumber: string | null;
  address: string | null;
  registeredAt: Date;
  defaultAmountMinor: bigint | null;
  creditMinor: bigint;
  preferredLanguage: string;
  status: MemberStatus;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}, balance?: MemberBalance): MemberDto {
  const dto: MemberDto = {
    id: member.id,
    memberNumber: member.memberNumber,
    fullName: member.fullName,
    phoneNumber: member.phoneNumber,
    alternativePhoneNumber: member.alternativePhoneNumber,
    address: member.address,
    registeredAt: member.registeredAt.toISOString(),
    defaultAmountMinor: member.defaultAmountMinor === null ? null : member.defaultAmountMinor.toString(),
    creditMinor: member.creditMinor.toString(),
    preferredLanguage: member.preferredLanguage,
    status: member.status,
    notes: member.notes,
    createdAt: member.createdAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
  };
  if (balance) {
    dto.balance = {
      principalOutstanding: balance.principalOutstanding.toString(),
      penaltyOutstanding: balance.penaltyOutstanding.toString(),
      penaltyApplied: balance.penaltyApplied.toString(),
      penaltyWaived: balance.penaltyWaived.toString(),
      creditMinor: balance.creditMinor.toString(),
      totalOutstanding: balance.totalOutstanding.toString(),
      principalPaid: balance.principalPaid.toString(),
      expectedTotal: balance.expectedTotal.toString(),
      overduePrincipal: balance.overduePrincipal.toString(),
      overdueCount: Number(balance.overdueCount),
      nextDueDate: balance.nextDueDate,
    };
  }
  return dto;
}

export async function listMembers(query: ListMembersQuery): Promise<{
  items: MemberDto[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 25));
  const where = baseWhere(query);
  const sortBy = query.sortBy ?? 'fullName';
  const sortDir = query.sortDir ?? 'asc';

  const [total, members] = await Promise.all([
    prisma.member.count({ where }),
    prisma.member.findMany({
      where,
      orderBy: { [sortBy]: sortDir },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const balances = await getMemberBalances(members.map((m) => m.id));
  return {
    items: members.map((m) => toDto(m, balances.get(m.id))),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function getMember(id: string): Promise<MemberDto & { balance: MemberDto['balance'] }> {
  const member = await prisma.member.findUnique({ where: { id } });
  if (!member) throw errors.notFound('Member not found');
  const balance = await getMemberBalance(id);
  return toDto(member, balance) as MemberDto & { balance: MemberDto['balance'] };
}

/**
 * A phone number may appear at most once across all members — in either the
 * primary or the alternative slot. Checking both directions keeps duplicate
 * members out no matter which field the number arrived through.
 */
async function assertPhoneAvailable(
  gateway: string,
  excludeMemberId: string | null,
  field: 'phoneNumber' | 'alternativePhoneNumber',
): Promise<void> {
  const clash = await prisma.member.findFirst({
    where: {
      ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}),
      OR: [{ phoneNumber: gateway }, { alternativePhoneNumber: gateway }],
    },
    select: { id: true, memberNumber: true, fullName: true },
  });
  if (clash) {
    throw errors.duplicate(
      `This phone number is already used by ${clash.fullName} (${clash.memberNumber})`,
      { field, existingMemberId: clash.id },
    );
  }
}

export interface CreateMemberInput {
  fullName: string;
  phoneNumber: string;
  alternativePhoneNumber?: string | null;
  address?: string | null;
  registeredAt?: CalendarDate;
  defaultAmountMinor?: bigint | null;
  preferredLanguage?: 'om' | 'en';
  status?: MemberStatus;
  notes?: string | null;
}

export async function createMember(
  input: CreateMemberInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<MemberDto> {
  const phone = normalisePhone(input.phoneNumber);
  if (!phone.ok) throw errors.validation(phone.reason, [{ field: 'phoneNumber', message: phone.reason }]);

  await assertPhoneAvailable(phone.gateway, null, 'phoneNumber');

  let alt: string | null = null;
  if (input.alternativePhoneNumber) {
    const altPhone = normalisePhone(input.alternativePhoneNumber);
    if (!altPhone.ok) throw errors.validation(altPhone.reason, [{ field: 'alternativePhoneNumber', message: altPhone.reason }]);
    await assertPhoneAvailable(altPhone.gateway, null, 'alternativePhoneNumber');
    alt = altPhone.gateway;
  }

  const member = await withTransaction(async (tx) => {
    const memberNumber = await nextMemberNumber(tx);
    const created = await tx.member.create({
      data: {
        memberNumber,
        fullName: input.fullName.trim(),
        phoneNumber: phone.gateway,
        alternativePhoneNumber: alt,
        address: input.address?.trim() || null,
        registeredAt: input.registeredAt ? new Date(`${input.registeredAt}T00:00:00.000Z`) : new Date(),
        defaultAmountMinor: input.defaultAmountMinor ?? null,
        preferredLanguage: input.preferredLanguage ?? 'om',
        status: input.status ?? 'ACTIVE',
        notes: input.notes?.trim() || null,
      },
    });
    await recordAudit({
      adminId: ctx.adminId,
      action: 'MEMBER_CREATED',
      entityType: 'member',
      entityId: created.id,
      after: { ...created },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    return created;
  });

  return getMember(member.id);
}

export interface UpdateMemberInput extends Partial<CreateMemberInput> {
  status?: MemberStatus;
}

export async function updateMember(
  id: string,
  input: UpdateMemberInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<MemberDto> {
  const existing = await prisma.member.findUnique({ where: { id } });
  if (!existing) throw errors.notFound('Member not found');

  const data: Prisma.MemberUpdateInput = {};
  if (input.fullName !== undefined) data.fullName = input.fullName.trim();
  if (input.phoneNumber !== undefined) {
    const phone = normalisePhone(input.phoneNumber);
    if (!phone.ok) throw errors.validation(phone.reason, [{ field: 'phoneNumber', message: phone.reason }]);
    await assertPhoneAvailable(phone.gateway, id, 'phoneNumber');
    data.phoneNumber = phone.gateway;
  }
  if (input.alternativePhoneNumber !== undefined) {
    if (input.alternativePhoneNumber === null || input.alternativePhoneNumber === '') {
      data.alternativePhoneNumber = null;
    } else {
      const phone = normalisePhone(input.alternativePhoneNumber);
      if (!phone.ok) throw errors.validation(phone.reason, [{ field: 'alternativePhoneNumber', message: phone.reason }]);
      await assertPhoneAvailable(phone.gateway, id, 'alternativePhoneNumber');
      data.alternativePhoneNumber = phone.gateway;
    }
  }
  if (input.address !== undefined) data.address = input.address?.trim() || null;
  if (input.defaultAmountMinor !== undefined) data.defaultAmountMinor = input.defaultAmountMinor;
  if (input.preferredLanguage !== undefined) data.preferredLanguage = input.preferredLanguage;
  if (input.status !== undefined) data.status = input.status;
  if (input.notes !== undefined) data.notes = input.notes?.trim() || null;
  if (input.registeredAt !== undefined) data.registeredAt = new Date(`${input.registeredAt}T00:00:00.000Z`);

  if (!Object.keys(data).length) return getMember(id);

  await prisma.member.update({ where: { id }, data });
  await recordAudit({
    adminId: ctx.adminId,
    action: 'MEMBER_UPDATED',
    entityType: 'member',
    entityId: id,
    before: { ...existing },
    after: data,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return getMember(id);
}

/** Archive instead of delete — financial history is never destroyed. */
export async function archiveMember(
  id: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<MemberDto> {
  const member = await prisma.member.findUnique({ where: { id } });
  if (!member) throw errors.notFound('Member not found');
  if (member.status === 'ARCHIVED') return getMember(id);

  const activeSchedules = await prisma.paymentSchedule.count({
    where: { memberId: id, status: { in: ['ACTIVE', 'PAUSED'] } },
  });
  if (activeSchedules > 0) {
    throw errors.conflict(
      `Member has ${activeSchedules} active or paused schedule(s). Cancel them before archiving.`,
      { activeSchedules },
    );
  }

  await prisma.member.update({ where: { id }, data: { status: 'ARCHIVED' } });
  await recordAudit({
    adminId: ctx.adminId,
    action: 'MEMBER_ARCHIVED',
    entityType: 'member',
    entityId: id,
    before: { status: member.status },
    after: { status: 'ARCHIVED' },
    ip: ctx.ip,
  });
  return getMember(id);
}

export async function restoreMember(
  id: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<MemberDto> {
  const member = await prisma.member.findUnique({ where: { id } });
  if (!member) throw errors.notFound('Member not found');
  await prisma.member.update({ where: { id }, data: { status: 'ACTIVE' } });
  await recordAudit({
    adminId: ctx.adminId,
    action: 'MEMBER_RESTORED',
    entityType: 'member',
    entityId: id,
    before: { status: member.status },
    after: { status: 'ACTIVE' },
    ip: ctx.ip,
  });
  return getMember(id);
}

/**
 * Permanently deletes a member and all associated records (receipts, penalties,
 * payments, occurrences, schedules, and SMS logs) inside a single transaction.
 */
export async function deleteMember(
  id: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<void> {
  const member = await prisma.member.findUnique({ where: { id } });
  if (!member) throw errors.notFound('Member not found');

  await withTransaction(async (tx) => {
    const memberPayments = await tx.payment.findMany({
      where: { memberId: id },
      select: { id: true },
    });
    const paymentIds = memberPayments.map((p) => p.id);
    if (paymentIds.length) {
      await tx.paymentReceipt.deleteMany({ where: { paymentId: { in: paymentIds } } });
    }
    await tx.penalty.deleteMany({ where: { memberId: id } });
    await tx.payment.deleteMany({ where: { memberId: id } });
    await tx.scheduleOccurrence.deleteMany({ where: { memberId: id } });
    await tx.paymentSchedule.deleteMany({ where: { memberId: id } });
    await tx.smsLog.deleteMany({ where: { memberId: id } });
    await tx.member.delete({ where: { id } });

    await recordAudit({
      adminId: ctx.adminId,
      action: 'MEMBER_DELETED',
      entityType: 'member',
      entityId: id,
      before: { ...member },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  });
}

export async function getMemberSummary(id: string): Promise<{
  member: MemberDto;
  balance: MemberDto['balance'];
  activeSchedules: number;
  overdueSchedules: number;
  schedules: unknown[];
  recentPayments: unknown[];
  penalties: unknown[];
}> {
  const member = await prisma.member.findUnique({ where: { id } });
  if (!member) throw errors.notFound('Member not found');
  const [balance, schedules, payments, penalties] = await Promise.all([
    getMemberBalance(id),
    prisma.paymentSchedule.findMany({
      where: { memberId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.payment.findMany({
      where: { memberId: id },
      orderBy: { paymentDate: 'desc' },
      take: 25,
      include: { member: { select: { fullName: true, memberNumber: true } } },
    }),
    prisma.penalty.findMany({
      where: { memberId: id },
      orderBy: { penaltyDate: 'desc' },
      take: 25,
      include: { member: { select: { fullName: true, memberNumber: true } } },
    }),
  ]);
  const dto = toDto(member, balance);
  const { scheduleToDto } = await import('./scheduleService');
  const { toPaymentDto } = await import('./paymentService');
  const { penaltyToDto } = await import('./penaltyService');
  const activeSchedules = schedules.filter((s) => s.status === 'ACTIVE').length;
  return {
    member: dto,
    balance: dto.balance,
    activeSchedules,
    overdueSchedules: Number(balance.overdueCount),
    schedules: schedules.map((s) => scheduleToDto({ ...s, member })),
    recentPayments: payments.map(toPaymentDto),
    penalties: penalties.map(penaltyToDto),
  };
}

export async function searchMembers(term: string, limit = 20): Promise<MemberDto[]> {
  const members = await prisma.member.findMany({
    where: {
      OR: [
        { fullName: { contains: term, mode: 'insensitive' } },
        { memberNumber: { contains: term, mode: 'insensitive' } },
        { phoneNumber: { contains: term.replace(/\D/g, '') || term } },
        { alternativePhoneNumber: { contains: term.replace(/\D/g, '') || term } },
      ],
    },
    take: limit,
    orderBy: { fullName: 'asc' },
  });
  const balances = await getMemberBalances(members.map((m) => m.id));
  return members.map((m) => toDto(m, balances.get(m.id)));
}

export interface PhoneDuplicateGroup {
  phoneNumber: string;
  members: Array<{ id: string; memberNumber: string; fullName: string; status: MemberStatus; slot: 'primary' | 'alternative' }>;
}

/**
 * Detects phone numbers claimed by more than one member (primary or
 * alternative slot). Read-only — used by the duplicates screen so the admin
 * can merge/clean data; enforcement happens on create/update.
 */
export async function findDuplicatePhones(): Promise<PhoneDuplicateGroup[]> {
  const members = await prisma.member.findMany({
    select: { id: true, memberNumber: true, fullName: true, status: true, phoneNumber: true, alternativePhoneNumber: true },
    orderBy: { createdAt: 'asc' },
  });
  const byPhone = new Map<string, PhoneDuplicateGroup['members']>();
  const push = (phone: string | null, m: (typeof members)[number], slot: 'primary' | 'alternative') => {
    if (!phone) return;
    const list = byPhone.get(phone) ?? [];
    if (!list.some((x) => x.id === m.id)) {
      list.push({ id: m.id, memberNumber: m.memberNumber, fullName: m.fullName, status: m.status, slot });
    }
    byPhone.set(phone, list);
  };
  for (const m of members) {
    push(m.phoneNumber, m, 'primary');
    push(m.alternativePhoneNumber, m, 'alternative');
  }
  return [...byPhone.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([phoneNumber, list]) => ({ phoneNumber, members: list }))
    .sort((a, b) => a.phoneNumber.localeCompare(b.phoneNumber));
}

/** Light existence check for nested resources (SMS history, statement). */
export async function memberExists(id: string): Promise<boolean> {
  const row = await prisma.member.findUnique({ where: { id }, select: { id: true } });
  return row !== null;
}

export { toDto as memberToDto };
