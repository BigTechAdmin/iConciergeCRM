-- Build 58 (Changes for Claude version 18): a counter receipt emailed to the person who
-- paid is one of the messages a council can word (Message Templates). Idempotent,
-- reference data, no demonstration fence, the same as 0118. On a database without the
-- message catalogue there is nothing to do.
DO $$
BEGIN
  IF to_regclass('platform.message_event') IS NULL THEN RETURN; END IF;
  INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES
    ('receipting.receipt_sent', 'ar', 'Counter receipt emailed',
     'The counter emails a receipt to the person who paid. The receipt itself is always added below the council''s words.',
     'service_updates', NULL, 290,
     '{"receiptNumber":"CR000123","total":"$385.00","payerName":"Sam Citizen","message":""}')
  ON CONFLICT (key) DO NOTHING;
  INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
  SELECT e.key, f.key,
         initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
         f.value #>> '{}',
         100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
    FROM platform.message_event e
    CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
   WHERE e.key = 'receipting.receipt_sent'
  ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO NOTHING;
END $$;
