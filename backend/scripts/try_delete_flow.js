/**
 * End-to-end probe of the delete → archive → cancel-schedules → archive flow
 * (the exact chain mobile/lib/features/members/member_actions.dart walks).
 *
 * Runs against the live server on 127.0.0.1:4000. Creates its own test data
 * and removes it again, so the real member list is untouched.
 *
 *   node scripts/try_delete_flow.js
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const BASE = `http://127.0.0.1:${process.env.PORT || 4000}/api/v1`;
const prisma = new PrismaClient();

const results = [];
function record(name, expected, actual, pass) {
  results.push({ name, expected, actual, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}\n        expected: ${expected}\n        actual:   ${actual}`);
}

async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    /* non-JSON body */
  }
  return { status: res.status, json };
}

function msg(r) {
  return r.json?.error?.message ?? JSON.stringify(r.json);
}

async function main() {
  // ── Auth: mint a valid dev access token (same secret/claims the app uses) ──
  const admin = await prisma.admin.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!admin) throw new Error('No admin exists yet — run POST /auth/setup first.');
  const token = jwt.sign(
    { sub: admin.id, tv: admin.tokenVersion, uname: admin.username, type: 'access' },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: '1h', issuer: 'membapay', audience: 'membapay-admin' },
  );

  const me = await call('GET', '/auth/me', { token });
  record('auth: GET /auth/me', 200, me.status, me.status === 200);

  const suffix = String(Date.now()).slice(-7);
  const ids = { a: null, b: null, schedule: null };

  try {
    // ── A: a member with zero records must still be hard-deletable ──────────
    const createA = await call('POST', '/members', {
      token,
      body: { fullName: 'ZZ Test Flow A', phoneNumber: `091${suffix}`, address: 'auto-test' },
    });
    record('create clean test member', 200, createA.status === 200 ? '200' : `${createA.status} ${msg(createA)}`, createA.status === 200);
    ids.a = createA.json?.data?.id ?? createA.json?.data?.member?.id ?? null;

    if (ids.a) {
      const delA = await call('DELETE', `/members/${ids.a}`, { token });
      record('member with no records CAN be deleted', 200, delA.status, delA.status === 200);
      ids.a = delA.status === 200 ? null : ids.a;
    }

    // ── B: a member with a schedule must be blocked, then archive ───────────
    const createB = await call('POST', '/members', {
      token,
      body: { fullName: 'ZZ Test Flow B', phoneNumber: `092${suffix}`, address: 'auto-test' },
    });
    record('create test member with schedule', 200, createB.status === 200 ? '200' : `${createB.status} ${msg(createB)}`, createB.status === 200);
    ids.b = createB.json?.data?.id ?? createB.json?.data?.member?.id ?? null;

    const sched = await call('POST', '/schedules', {
      token,
      body: {
        memberId: ids.b,
        amountMinor: '100000',
        startDate: '2027-01-01',
        recurrenceType: 'MONTHLY',
        intervalMonths: 1,
        gracePeriodDays: 0,
      },
    });
    record('create ACTIVE schedule (future start)', 200, sched.status === 200 ? '200' : `${sched.status} ${msg(sched)}`, sched.status === 200);
    ids.schedule = sched.json?.data?.id ?? sched.json?.data?.schedule?.id ?? null;
    if (!ids.schedule) {
      const list = await call('GET', `/schedules?memberId=${ids.b}`, { token });
      const items = list.json?.data?.items ?? list.json?.data ?? [];
      ids.schedule = items[0]?.id ?? null;
    }

    // Step 1 of the app flow: DELETE → 409 with the exact copy the UI quotes.
    const delB = await call('DELETE', `/members/${ids.b}`, { token });
    record('delete blocked (409 CONFLICT)', 409, delB.status, delB.status === 409);
    record(
      'blocked message matches UI copy',
      'Member has financial or messaging records and cannot be deleted. Archive the member instead.',
      msg(delB),
      msg(delB) === 'Member has financial or messaging records and cannot be deleted. Archive the member instead.',
    );

    // Step 2: archive → must also be blocked while the schedule is active.
    const arc1 = await call('POST', `/members/${ids.b}/archive`, { token });
    record('archive blocked by ACTIVE schedule (409)', 409, arc1.status, arc1.status === 409);
    record(
      'archive-block message tells admin to cancel schedules',
      'Cancel them before archiving.',
      msg(arc1),
      /Cancel them before archiving/.test(msg(arc1)),
    );

    // Step 3: cancel the schedule, exactly like the "Cancel & archive" dialog.
    const cancel = await call('POST', `/schedules/${ids.schedule}/cancel`, {
      token,
      body: { reason: 'Member archived' },
    });
    record('cancel schedule', 200, cancel.status, cancel.status === 200);

    // Step 4: archive now succeeds.
    const arc2 = await call('POST', `/members/${ids.b}/archive`, { token });
    record('archive after cancelling schedule', 200, arc2.status, arc2.status === 200);
    record('member status is ARCHIVED', 'ARCHIVED', arc2.json?.data?.status, arc2.json?.data?.status === 'ARCHIVED');

    // Step 5: restore reverses it.
    const restore = await call('POST', `/members/${ids.b}/restore`, { token });
    record('restore back to ACTIVE', 'ACTIVE', restore.json?.data?.status, restore.json?.data?.status === 'ACTIVE');
  } finally {
    // ── Cleanup: remove test rows directly (business rules intentionally ────
    // block hard-deleting a member that ever had a schedule).
    try {
      if (ids.schedule) await prisma.paymentSchedule.delete({ where: { id: ids.schedule } });
      if (ids.b) await prisma.member.delete({ where: { id: ids.b } });
      if (ids.a) await prisma.member.delete({ where: { id: ids.a } }).catch(() => {});
      await prisma.auditLog.deleteMany({ where: { entityId: { in: [ids.a, ids.b].filter(Boolean) } } });
      console.log('\nCleanup: test member/schedule/audit rows removed.');
    } catch (err) {
      console.error(`\nCleanup warning: ${err.message}`);
    }
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
