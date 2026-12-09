/**
 * One-off, idempotent fix: money values already carry their currency
 * (moneyVar() in src/services/smsService.ts appends " Birr"), but stored
 * text still contained a literal currency word right after a money
 * placeholder - so automatic SMS rendered "500.00 Birr Birr".
 *
 * Phase 1 - sms_templates: remove ONLY a currency word (Birr/ETB) that
 *           immediately follows {amount} / {penalty_amount} /
 *           {outstanding_amount}, then re-render every template with
 *           realistic moneyVar() values as a check.
 * Phase 2 - sms_logs: collapse any doubled currency word inside the message
 *           text of rows that already contain one (historical sends), and
 *           recompute encoding/parts because the text got shorter.
 *
 * Nothing else in the wording is touched, and running it again finds
 * nothing to do.
 *
 * Usage (DATABASE_URL must point at the target database):
 *   DATABASE_URL=postgresql://... node fix_birr.js
 */
const { PrismaClient } = require('@prisma/client');

const MONEY_VARS = ['amount', 'penalty_amount', 'outstanding_amount'];
const CURRENCY_WORDS = ['Birr', 'ETB'];
const DOUBLED = /\b(Birr|ETB)\s+(Birr|ETB)\b/g;
// Separate non-global copy: .test() on a /g/ regex is stateful (lastIndex).
const DOUBLED_TEST = /\b(Birr|ETB)\s+(Birr|ETB)\b/;

function fixBody(body) {
  let out = body;
  for (const v of MONEY_VARS) {
    for (const word of CURRENCY_WORDS) {
      const re = new RegExp(`(\\{${v}\\})\\s+${word}\\b`, 'g');
      out = out.replace(re, '$1');
    }
  }
  // Safety net for any other doubled currency word.
  out = out.replace(/\b(Birr|ETB)\s+(Birr|ETB)\b/g, '$1');
  return out;
}

// --- mirrors detectEncoding()/countParts() in src/services/smsService.ts ---
function detectEncoding(message) {
  return /^[\x20-\x7E\r\nÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿ€]+$/u.test(message)
    ? 'GSM7'
    : 'UCS2';
}
function countParts(message) {
  const encoding = detectEncoding(message);
  if (encoding === 'GSM7') return message.length <= 160 ? 1 : Math.ceil(message.length / 153);
  return message.length <= 70 ? 1 : Math.ceil(message.length / 67);
}

function renderSample(body) {
  return body
    .replace(/\{member_name\}/g, 'ibrahim kamil')
    .replace(/\{amount\}/g, '10.00 Birr')
    .replace(/\{penalty_amount\}/g, '0.00 Birr')
    .replace(/\{outstanding_amount\}/g, '500.00 Birr')
    .replace(/\{due_date\}/g, '04/12/2026')
    .replace(/\{receipt_number\}/g, 'RCP-2026-000123');
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL environment variable not set');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    // ---- Phase 1: templates -------------------------------------------
    const templates = await prisma.smsTemplate.findMany({ orderBy: [{ language: 'asc' }, { messageType: 'asc' }] });
    console.log(`Templates found: ${templates.length}`);

    let tplChanged = 0;
    for (const t of templates) {
      const fixed = fixBody(t.body);
      if (fixed === t.body) continue;
      tplChanged += 1;
      console.log(`[TEMPLATE] ${t.language}/${t.messageType} (key=${t.key})`);
      console.log(`  before: ${t.body}`);
      console.log(`  after : ${fixed}`);
      await prisma.smsTemplate.update({ where: { id: t.id }, data: { body: fixed } });
    }
    if (!tplChanged) console.log('Templates: nothing to fix.');

    const after = await prisma.smsTemplate.findMany({ orderBy: [{ language: 'asc' }, { messageType: 'asc' }] });
    let badTpl = 0;
    for (const t of after) {
      const rendered = renderSample(t.body);
      if (DOUBLED_TEST.test(rendered)) {
        badTpl += 1;
        console.log(`BAD  ${t.language}/${t.messageType}: ${rendered}`);
      }
    }
    console.log(`Templates check: ${badTpl === 0 ? 'PASS (no doubled currency)' : `FAIL (${badTpl})`}`);

    // ---- Phase 2: historical sms_logs ---------------------------------
    const logs = await prisma.smsLog.findMany({
      where: { message: { contains: 'Birr Birr' } },
      orderBy: { createdAt: 'asc' },
    });
    const alsoEtb = await prisma.smsLog.findMany({
      where: { message: { contains: 'ETB ETB' } },
      orderBy: { createdAt: 'asc' },
    });
    const targets = [...new Map([...logs, ...alsoEtb].map((r) => [r.id, r])).values()];
    console.log(`\nSMS logs with doubled currency: ${targets.length}`);

    let logChanged = 0;
    for (const r of targets) {
      const fixed = r.message.replace(DOUBLED, '$1');
      if (fixed === r.message) continue;
      logChanged += 1;
      console.log(`[SMS_LOG] ${r.createdAt.toISOString()} ${r.messageType}/${r.status} id=${r.id}`);
      console.log(`  before: ${r.message}`);
      console.log(`  after : ${fixed}`);
      await prisma.smsLog.update({
        where: { id: r.id },
        data: { message: fixed, encoded: detectEncoding(fixed), parts: countParts(fixed) },
      });
    }
    if (!logChanged) console.log('SMS logs: nothing to fix.');

    // ---- Final verification -------------------------------------------
    const badLogs = await prisma.smsLog.count({
      where: { OR: [{ message: { contains: 'Birr Birr' } }, { message: { contains: 'ETB ETB' } }] },
    });
    const badTemplates = after.filter((t) => DOUBLED_TEST.test(renderSample(t.body))).length;
    console.log(`\nRESULT: templates fixed=${tplChanged} (still bad=${badTemplates}), sms_logs fixed=${logChanged} (still bad=${badLogs})`);
    process.exit(badLogs === 0 && badTemplates === 0 ? 0 : 1);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('Error:', e);
  process.exit(1);
});
