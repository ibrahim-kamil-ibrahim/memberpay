import { describe, expect, it } from 'vitest';
import { moneyVar, renderTemplate } from '../src/services/smsService';

describe('SMS currency rendering', () => {
  it('does not double Birr for the Afaan Oromoo due reminder template', () => {
    const body =
      'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} Birr guyyaa {due_date} irratti kaffalamuu qaba. Maaloo yeroo isaa keessatti kaffalaa. Galatoomaa.';
    const rendered = renderTemplate(body, {
      member_name: 'Chaltu',
      amount: moneyVar(50000n),
      due_date: '04/12/2026',
    });
    expect(rendered).toBe(
      'Akkam jirtu Chaltu? Kaffaltiin keessan 500.00 Birr guyyaa 04/12/2026 irratti kaffalamuu qaba. Maaloo yeroo isaa keessatti kaffalaa. Galatoomaa.',
    );
    expect(rendered).not.toContain('Birr Birr');
  });

  it('does not append ETB after a money placeholder in English templates', () => {
    const body =
      'Hello {member_name}, your payment of {amount} ETB is due on {due_date}. Please pay on time. Thank you.';
    const rendered = renderTemplate(body, {
      member_name: 'Abebe',
      amount: moneyVar(25000n),
      due_date: '04/12/2026',
    });
    expect(rendered).toContain('your payment of 250.00 Birr is due on 04/12/2026');
    expect(rendered).not.toContain('Birr ETB');
  });

  it('handles every money placeholder used by default templates', () => {
    const body =
      'Adabbiin {penalty_amount} Birr. Hafee {outstanding_amount} Birr. Kaabaa {credit_amount} Birr.';
    const rendered = renderTemplate(body, {
      penalty_amount: moneyVar(5000n),
      outstanding_amount: moneyVar(30000n),
      credit_amount: moneyVar(1000n),
    });
    expect(rendered).toBe('Adabbiin 50.00 Birr. Hafee 300.00 Birr. Kaabaa 10.00 Birr.');
  });

  it('leaves a currency word that does not follow a money placeholder alone', () => {
    expect(renderTemplate('Hello {member_name} Birr team', { member_name: 'Abebe' })).toBe(
      'Hello Abebe Birr team',
    );
    expect(renderTemplate('Pay in ETB at the office', {})).toBe('Pay in ETB at the office');
  });

  it('leaves already-clean Oromoo templates unchanged', () => {
    const body =
      'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} guyyaa {due_date} irratti kaffalamuu qaba.';
    expect(
      renderTemplate(body, {
        member_name: 'Chaltu',
        amount: moneyVar(50000n),
        due_date: '04/12/2026',
      }),
    ).toBe(
      'Akkam jirtu Chaltu? Kaffaltiin keessan 500.00 Birr guyyaa 04/12/2026 irratti kaffalamuu qaba.',
    );
  });
});
