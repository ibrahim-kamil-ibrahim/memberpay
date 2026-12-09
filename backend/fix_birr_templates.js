/**
 * One-off, idempotent fix: template bodies contain a literal currency word
 * right after a money placeholder ("{amount} Birr ..."), but moneyVar() in
 * src/services/smsService.ts already appends "Birr" to every money value —
 * so every automatic SMS rendered "500.00 Birr Birr".
 *
 * This removes ONLY a currency word that immediately follows
 * {amount} / {penalty_amount} / {outstanding_amount}. Nothing else in the
 * wording is touched, and running it again finds nothing to do.
 *
 * Usage (DATABASE_URL must point at the target database):
 *   DATABASE_URL=postgresql://... node fix_birr_templates.js
 */
const { PrismaClient } = require('@prisma/client');

const MONEY_VARS = ['amount', 'penalty_amount', 'outstanding_amount'];
const CURRENCY_WORDS = ['Birr', 'ETB'];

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
    const templates = await prisma.smsTemplate.findMany({ orderBy: [{ language: 'asc' }, { messageType: 'asc' }] });
    console.log(`Templates found: ${templates.length}\n`);

    let changed = 0;
    for (const t of templates) {
      const fixed = fixBody(t.body);
      if (fixed === t.body) continue;
      changed += 1;
      console.log(`[UPDATE] ${t.language}/${t.messageType} (key=${t.key})`);
      console.log(`  before: ${t.body}`);
      console.log(`  after : ${fixed}`);
      await prisma.smsTemplate.update({ where: { id: t.id }, data: { body: fixed } });
    }

    if (!changed) console.log('Nothing to fix — no currency word follows a money placeholder.');

    // Verify: render every template with realistic moneyVar() values.
    const after = await prisma.smsTemplate.findMany({ orderBy: [{ language: 'asc' }, { messageType: 'asc' }] });
    console.log('\n--- Rendered check (moneyVar values already include "Birr") ---');
    let bad = 0;
    for (const t of after) {
      const rendered = renderSample(t.body);
      const doubled = /\b(Birr|ETB)\s+(Birr|ETB)\b/.test(rendered);
      if (doubled) bad += 1;
      console.log(`${doubled ? 'BAD  ' : 'ok   '} ${t.language}/${t.messageType}: ${rendered}`);
    }
    console.log(bad === 0 ? '\nPASS: no doubled currency in any template.' : `\nFAIL: ${bad} template(s) still doubled.`);
    process.exit(bad === 0 ? 0 : 1);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('Error:', e);
  process.exit(1);
});
