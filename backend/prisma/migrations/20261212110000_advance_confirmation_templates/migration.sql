-- Advance/overpayment confirmation templates (Phase 6).
-- The ADVANCE_CONFIRMATION enum value is added by the preceding migration
-- 20261212100000_penalty_payment_credit_upgrade, which runs first.
-- Additive only: ON CONFLICT DO NOTHING keeps existing templates untouched.

INSERT INTO sms_templates (id, key, name, language, message_type, body, enabled, description, created_at, updated_at)
VALUES
  (gen_random_uuid(), 'advance_confirmation', 'Advance payment confirmation', 'en', 'ADVANCE_CONFIRMATION',
   'Hello {member_name}, your advance payment of {amount} (Receipt: {receipt_number}) has been recorded. Available credit: {credit_amount}. Total outstanding: {outstanding_amount}. Thank you.',
   true, 'Sent after the administrator records an advance or overpayment', now(), now()),
  (gen_random_uuid(), 'advance_confirmation', 'Mirkaneessa kaffaltii dabalata', 'om', 'ADVANCE_CONFIRMATION',
   'Akkam jirtu {member_name}? Kaffaltiin dabalata {amount} (Fiyaayalessa {receipt_number}) galamaa''eera. Kaabaa hafe: {credit_amount}. Waliigala kaffaltii hafee {outstanding_amount}. Galatoomaa.',
   true, 'Sent after the administrator records an advance or overpayment', now(), now())
ON CONFLICT (key, language) DO NOTHING;
