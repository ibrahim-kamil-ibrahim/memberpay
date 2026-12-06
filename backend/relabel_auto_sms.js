/**
 * One-off, idempotent cleanup: automatic SMS rows that were written with
 * messageType 'MANUAL' by the old direct-send path in queueAutomaticSms().
 *
 * The automatic idempotency key prefix tells us what the row really was:
 *   auto:DUE_REMINDER:...  -> DUE_REMINDER
 *   auto:DUE_TODAY:...     -> DUE_TODAY
 *   auto:OVERDUE:...       -> OVERDUE
 *   auto:PENALTY:...       -> PENALTY
 *
 * Rows are only touched when messageType is still 'MANUAL', so running this
 * twice is safe: the second run finds nothing to do.
 *
 * Usage (DATABASE_URL must point at the target database):
 *   DATABASE_URL=postgresql://... node relabel_auto_sms.js
 *
 * Prints the counts first and asks for explicit confirmation. Nothing is
 * written until you type "yes".
 */
const { PrismaClient } = require('@prisma/client');
const readline = require('node:readline/promises');

const TARGETS = [
  { prefix: 'auto:DUE_REMINDER:', type: 'DUE_REMINDER' },
  { prefix: 'auto:DUE_TODAY:', type: 'DUE_TODAY' },
  { prefix: 'auto:OVERDUE:', type: 'OVERDUE' },
  { prefix: 'auto:PENALTY:', type: 'PENALTY' },
];

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL environment variable not set');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    // ---- Phase 1: count only (no writes) --------------------------------
    const counts = [];
    for (const target of TARGETS) {
      const n = await prisma.smsLog.count({
        where: { messageType: 'MANUAL', idempotencyKey: { startsWith: target.prefix } },
      });
      counts.push({ ...target, n });
    }

    console.log('Rows currently labelled MANUAL but actually automatic:');
    let total = 0;
    for (const c of counts) {
      total += c.n;
      console.log(`  ${c.prefix}*  ->  ${c.type}   ${c.n}`);
    }
    console.log(`  TOTAL: ${total}`);

    if (total === 0) {
      console.log('Nothing to relabel. Either already correct, or no matching rows.');
      return;
    }

    // Show a few examples so the operator can sanity-check before agreeing.
    const sample = await prisma.smsLog.findMany({
      where: { messageType: 'MANUAL', idempotencyKey: { startsWith: 'auto:' } },
      select: { id: true, recipient: true, idempotencyKey: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    console.log('\nSample rows:');
    for (const row of sample) {
      console.log(`  ${row.id}  ${row.recipient}  ${row.idempotencyKey}  ${row.createdAt.toISOString()}`);
    }

    // ---- Phase 2: explicit confirmation ---------------------------------
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`\nRelabel ${total} rows? Type "yes" to continue: `);
    rl.close();

    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('Aborted. No rows were changed.');
      return;
    }

    // ---- Phase 3: update (still guarded by messageType = MANUAL) ---------
    let updated = 0;
    for (const c of counts) {
      if (c.n === 0) continue;
      const res = await prisma.smsLog.updateMany({
        where: { messageType: 'MANUAL', idempotencyKey: { startsWith: c.prefix } },
        data: { messageType: c.type },
      });
      updated += res.count;
      console.log(`  relabelled ${res.count} row(s): ${c.prefix}* -> ${c.type}`);
    }
    console.log(`Done. Relabelled ${updated} row(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('Error:', e);
  process.exit(1);
});
