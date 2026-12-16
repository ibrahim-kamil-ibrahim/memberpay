import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  // Ensure default tiered penalty rule exists: Days 1-5 = 10 ETB/day, Day 6+ = 20 ETB/day
  const existingRule = await prisma.penaltyRule.findFirst({ where: { isDefault: true } });
  const tieredParams = {
    rules: [
      { fromDay: 1, toDay: 5, amountMinor: '1000' },
      { fromDay: 6, toDay: null, amountMinor: '2000' },
    ],
    defaultAmountMinor: '2000',
  };

  if (!existingRule) {
    await prisma.penaltyRule.create({
      data: {
        name: 'Default Tiered Daily (Days 1-5: 10 ETB, Day 6+: 20 ETB)',
        method: 'CUSTOM_RULE',
        enabled: true,
        isDefault: true,
        gracePeriodDays: 0,
        frequency: 'DAILY',
        params: tieredParams,
        version: 1,
        notes: 'Overdue days 1-5: 10 ETB/day; day 6+: 20 ETB/day',
      },
    });
  }

  // Ensure default settings exist
  const defaultSettings: Array<{ key: string; value: unknown; description: string }> = [
    {
      key: 'reminders',
      value: {
        enabled: true,
        dueReminderDaysBefore: [1],
        dueTodayReminder: true,
        overdueReminderEnabled: true,
        overdueReminderIntervalDays: 1,
        overdueReminderHour: 9,
        overdueMaxReminders: null,
        overdueReminderDaysAfter: [1, 2, 3, 4, 5, 6, 7],
        penaltyNotificationEnabled: true,
        confirmationSmsEnabled: true,
        scheduleChangeSmsEnabled: false,
        quietHoursStart: 21,
        quietHoursEnd: 7,
      },
      description: 'Automatic SMS reminder schedule',
    },
    {
      key: 'sms_provider',
      value: {
        provider: 'console',
        name: 'Local console adapter',
        apiKey: '',
        apiSecret: '',
        senderId: '',
        endpoint: '',
        authType: 'bearer',
        timeoutMs: 15000,
        maxRetries: 3,
        retryBackoffSeconds: 30,
        encoding: 'auto',
      },
      description: 'SMS gateway configuration',
    },
    {
      key: 'penalties',
      value: { enabled: true, graceResumeMode: 'resume' },
      description: 'Global penalty engine toggle & grace resume mode (resume | restart)',
    },
    {
      key: 'payments',
      value: { overpaymentPolicy: 'credit', allowPartialPayments: true, receiptPrefix: 'RCP' },
      description: 'Payment collection behavior',
    },
  ];

  for (const s of defaultSettings) {
    await prisma.setting.upsert({
      where: { key: s.key },
      update: {},
      create: { key: s.key, value: s.value as never, description: s.description },
    });
  }

  // Ensure Afaan Oromoo and English SMS templates exist
  const templates: Array<{
    key: string;
    language: string;
    name: string;
    messageType: 'DUE_REMINDER' | 'DUE_TODAY' | 'OVERDUE' | 'PENALTY' | 'PAYMENT_CONFIRMATION' | 'ADVANCE_CONFIRMATION' | 'BALANCE_UPDATE' | 'SCHEDULE_CHANGE';
    body: string;
  }> = [
    {
      key: 'due_reminder',
      language: 'om',
      name: 'Yaadachiisa Kaffaltii (Oromoo)',
      messageType: 'DUE_REMINDER',
      body: 'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} guyyaa {due_date} irratti kaffalamuu qaba. Maaloo yeroo isaa keessatti kaffalaa. Galatoomaa.',
    },
    {
      key: 'due_reminder',
      language: 'en',
      name: 'Payment Due Reminder (English)',
      messageType: 'DUE_REMINDER',
      body: 'Hello {member_name}, your payment of {amount} is due on {due_date}. Please pay on time. Thank you.',
    },
    {
      key: 'due_today',
      language: 'om',
      name: 'Kaffaltii Har’aa (Oromoo)',
      messageType: 'DUE_TODAY',
      body: 'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} har’a ({due_date}) kaffalamuu qaba. Maaloo kaffalaa. Galatoomaa.',
    },
    {
      key: 'due_today',
      language: 'en',
      name: 'Payment Due Today (English)',
      messageType: 'DUE_TODAY',
      body: 'Hello {member_name}, your payment of {amount} is due today ({due_date}). Please pay today. Thank you.',
    },
    {
      key: 'overdue',
      language: 'om',
      name: 'Kaffaltii Yeroo Darbe (Oromoo)',
      messageType: 'OVERDUE',
      body: 'Akkam jirtu {member_name}? Kaffaltiin bu’uuraa {amount} yeroo isaa keessatti hin kaffalamne. Adabbiin waliigalaa {penalty_amount} dabalameera. Waliigala kaffaltii hafee {outstanding_amount}. Maaloo kaffalaa.',
    },
    {
      key: 'overdue',
      language: 'en',
      name: 'Overdue Reminder (English)',
      messageType: 'OVERDUE',
      body: 'Hello {member_name}, your principal of {amount} is overdue. Total penalty so far: {penalty_amount}. Total outstanding: {outstanding_amount}. Please pay as soon as possible.',
    },
    {
      key: 'payment_confirmation',
      language: 'om',
      name: 'Mirkaneessa Kaffaltii (Oromoo)',
      messageType: 'PAYMENT_CONFIRMATION',
      body: 'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} mirkanaa’eera (Nagahee: {receipt_number}). Kaffaltii hafe: {outstanding_amount}. Galatoomaa.',
    },
    {
      key: 'payment_confirmation',
      language: 'en',
      name: 'Payment Confirmation (English)',
      messageType: 'PAYMENT_CONFIRMATION',
      body: 'Hello {member_name}, your payment of {amount} has been received (Receipt: {receipt_number}). Remaining balance: {outstanding_amount}. Thank you.',
    },
    {
      key: 'advance_confirmation',
      language: 'en',
      name: 'Advance Payment Confirmation (English)',
      messageType: 'ADVANCE_CONFIRMATION',
      body: 'Hello {member_name}, your advance payment of {amount} (Receipt: {receipt_number}) has been recorded. Available credit: {credit_amount}. Total outstanding: {outstanding_amount}. Thank you.',
    },
    {
      key: 'advance_confirmation',
      language: 'om',
      name: 'Mirkaneessa Kaffaltii Dabalata (Oromoo)',
      messageType: 'ADVANCE_CONFIRMATION',
      body: 'Akkam jirtu {member_name}? Kaffaltiin dabalata {amount} (Fiyaayalessa {receipt_number}) galamaa\'eera. Kaabaa hafe: {credit_amount}. Waliigala kaffaltii hafee {outstanding_amount}. Galatoomaa.',
    },
  ];

  for (const t of templates) {
    await prisma.smsTemplate.upsert({
      where: { key_language: { key: t.key, language: t.language } },
      update: {},
      create: t,
    });
  }

  console.log('Seed completed successfully.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
