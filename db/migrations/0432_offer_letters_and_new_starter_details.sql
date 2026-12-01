/* =============================================================================
 * 0432 OFFER AND CONTRACT LETTERS, AND THE NEW STARTER'S OWN DETAILS (WP09.02)
 *
 * LETTERS. The council keeps its offer and contract letters as templates with
 * {{merge_fields}}. A letter is generated for an application from a template,
 * with the salary and start date offered, kept as it was generated, printed or
 * emailed to the candidate, and the candidate's answer recorded. The two
 * templates loaded here are proposals for the council to replace with its own
 * wording; neither is legal advice.
 *
 * THE NEW STARTER'S DETAILS. From the onboarding case, the new starter is sent
 * a single-use link (signed, expiring) to a form on which they give their tax
 * file number declaration answers, their super fund (or the council's default),
 * their bank account and an emergency contact. What they give is held here,
 * not written to the employee record, until a payroll officer reviews it and
 * applies it, so nothing reaches a pay run unread. The tax file number and
 * the account number are shown to staff only in part. The table is not on the
 * row-change audit, because that log keeps every column it is given and would
 * hold the full tax file number and account number for good; who invited,
 * submitted and applied, and when, is kept on the row itself.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.hr_letter_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('offer','contract')),
  name        text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.hr_letter (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  letter_number   text UNIQUE NOT NULL,
  application_id  uuid NOT NULL REFERENCES property.application(id) ON DELETE CASCADE,
  template_id     uuid REFERENCES property.hr_letter_template(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('offer','contract')),
  subject         text NOT NULL,
  body            text NOT NULL,
  offered_salary  numeric,
  start_date      date,
  employment_type text,
  generated_by    uuid,
  generated_at    timestamptz NOT NULL DEFAULT now(),
  sent_to         text,
  sent_at         timestamptz,
  response        text CHECK (response IN ('accepted','declined')),
  responded_at    timestamptz,
  response_note   text
);
CREATE INDEX IF NOT EXISTS ix_hr_letter_application ON property.hr_letter (application_id, generated_at DESC);

CREATE TABLE IF NOT EXISTS property.new_starter_entry (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  onboarding_case_id  uuid NOT NULL REFERENCES property.onboarding_case(id) ON DELETE CASCADE,
  employee_id         uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','submitted','applied','cancelled')),
  token_nonce         text,
  link_sent_to        text,
  link_sent_at        timestamptz,
  expires_at          timestamptz,
  submitted_at        timestamptz,
  tfn                 text,
  residency           text CHECK (residency IN ('resident','foreign','working_holiday')),
  claims_tax_free_threshold boolean,
  has_study_debt      boolean,
  super_choice        text CHECK (super_choice IN ('own','default')),
  super_fund_name     text,
  super_fund_abn      text,
  super_fund_usi      text,
  super_member_number text,
  bank_bsb            text,
  bank_account_number text,
  bank_account_name   text,
  emergency_name      text,
  emergency_phone     text,
  applied_at          timestamptz,
  applied_by          uuid,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_new_starter_entry_live ON property.new_starter_entry (onboarding_case_id) WHERE status IN ('invited','submitted');

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('HR_LETTER_NUMBER', 'Offer and contract letter number', 'HRL', 1, 5)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.hr_letter_template (kind, name, subject, body)
SELECT 'offer', 'Offer of employment (proposal wording)', 'Offer of employment: {{positionTitle}}',
'Dear {{firstName}}

Thank you for applying for the position of {{positionTitle}} with {{councilName}}. I am pleased to offer you this position on the following terms.

Position: {{positionTitle}}
Team: {{orgUnit}}
Grade: {{grade}}
Employment: {{employmentType}}
Salary: {{salary}} a year
Start date: {{startDate}}

The offer is subject to the pre-employment checks the position requires. Please let us know whether you accept by replying to this letter. Once you accept, we will send you a link to give us your tax, superannuation and bank details.

Yours sincerely

{{officerName}}
{{councilName}}'
WHERE NOT EXISTS (SELECT 1 FROM property.hr_letter_template WHERE kind='offer');

INSERT INTO property.hr_letter_template (kind, name, subject, body)
SELECT 'contract', 'Contract of employment (proposal wording)', 'Contract of employment: {{positionTitle}}',
'Contract of employment between {{councilName}} and {{fullName}}

1. Position. You are employed as {{positionTitle}} in {{orgUnit}}, at grade {{grade}}, on a {{employmentType}} basis.
2. Commencement. Your employment starts on {{startDate}}.
3. Remuneration. Your salary is {{salary}} a year, paid fortnightly, plus superannuation as required by law.
4. Instrument. Your employment is covered by the industrial instrument that applies to the position.
5. Other terms. The council''s policies, as amended from time to time, apply to your employment.

Signed for {{councilName}}: {{officerName}}, {{today}}

Signed by the employee: ____________________   Date: __________'
WHERE NOT EXISTS (SELECT 1 FROM property.hr_letter_template WHERE kind='contract');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hr_letter_template','hr_letter'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
