-- Remove duplicate currency words from SMS text.
--
-- Money placeholders ({amount}, {penalty_amount}, {outstanding_amount},
-- {credit_amount}) are rendered with the currency already appended
-- ("500.00 Birr"). Some default templates and already-rendered messages
-- contained a literal "Birr"/"ETB" right after the placeholder, producing
-- "500.00 Birr Birr" (Afaan Oromoo) or "500.00 Birr ETB" (English).

-- 1. Templates: drop only a currency word that directly follows a money
--    placeholder, then collapse any other doubled currency word.
UPDATE sms_templates
SET body = regexp_replace(
             regexp_replace(
               body,
               '(\{(amount|penalty_amount|outstanding_amount|credit_amount)\})\s+(Birr|ETB)\M',
               '\1',
               'g'
             ),
             '\m(Birr|ETB)\s+(Birr|ETB)\M',
             '\1',
             'g'
           )
WHERE body ~ '\{(amount|penalty_amount|outstanding_amount|credit_amount)\}\s+(Birr|ETB)\M'
   OR body ~ '\m(Birr|ETB)\s+(Birr|ETB)\M';

-- 2. SMS logs: collapse doubled currency words in rendered messages and
--    recompute the part count because the text got shorter.
WITH fixed AS (
  SELECT
    id,
    encoding,
    regexp_replace(message, '\m(Birr|ETB)\s+(Birr|ETB)\M', '\1', 'g') AS new_message
  FROM sms_logs
  WHERE message ~ '\m(Birr|ETB)\s+(Birr|ETB)\M'
)
UPDATE sms_logs l
SET message = f.new_message,
    parts = CASE
      WHEN f.encoding = 'GSM7' THEN
        CASE WHEN char_length(f.new_message) <= 160 THEN 1
             ELSE ceil(char_length(f.new_message) / 153.0)::int END
      ELSE
        CASE WHEN char_length(f.new_message) <= 70 THEN 1
             ELSE ceil(char_length(f.new_message) / 67.0)::int END
    END
FROM fixed f
WHERE l.id = f.id;
