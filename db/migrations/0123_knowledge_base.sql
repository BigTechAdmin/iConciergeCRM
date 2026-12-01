-- =============================================================================
-- 0123_knowledge_base.sql — Knowledge Base module.
--   Articles with a split internal (corporate/staff) body and external
--   (customer-facing) body, categories, per-user favourites, and attachments
--   that can be internal-only or public. Articles may be AI-generated from a URL
--   and emailed to customers as nicely formatted HTML. Designed to link to
--   Service Requests / a call centre / chatbot later.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.kb_category (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text,
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.kb_article (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_number text UNIQUE,
  title          text NOT NULL,
  slug           text,
  category_id    uuid REFERENCES property.kb_category(id) ON DELETE SET NULL,
  summary        text,                                       -- short blurb (list + email intro)
  internal_body  text,                                       -- HTML — staff / corporate knowledge
  external_body  text,                                       -- HTML — what a customer may see
  tags           text,                                       -- comma-separated, feeds search
  status         text NOT NULL DEFAULT 'draft',              -- draft | published | archived
  source_url     text,                                       -- when generated/derived from a page
  is_ai_generated boolean NOT NULL DEFAULT false,
  view_count     int NOT NULL DEFAULT 0,
  created_by     uuid REFERENCES platform.app_user(id),
  updated_by     uuid REFERENCES platform.app_user(id),
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kb_article_status ON property.kb_article (status);
CREATE INDEX IF NOT EXISTS idx_kb_article_category ON property.kb_article (category_id);

CREATE TABLE IF NOT EXISTS property.kb_attachment (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id   uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  filename     text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/octet-stream',
  byte_size    int NOT NULL DEFAULT 0,
  data         bytea NOT NULL,
  is_public    boolean NOT NULL DEFAULT false,               -- true = may be shared with customers
  uploaded_by  uuid REFERENCES platform.app_user(id),
  uploaded_name text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kb_attachment_article ON property.kb_attachment (article_id);

CREATE TABLE IF NOT EXISTS property.kb_favorite (
  article_id uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, user_id)
);

-- Start after the two seeded articles (KB0001, KB0002) so generated numbers don't collide.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('KB_ARTICLE_NUMBER', 'Knowledge base article number', 'KB', 3, 4)
ON CONFLICT (code) DO NOTHING;

-- --- Permissions -------------------------------------------------------------
UPDATE platform.app_role SET permissions = array_append(permissions, 'kb.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('kb.*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'kb.view')
  WHERE code IN ('finance_officer','read_only')
    AND NOT ('kb.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));

-- --- A couple of starter articles -------------------------------------------
DO $$
DECLARE v_cat uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.kb_article) THEN RETURN; END IF;
  INSERT INTO property.kb_category (name, description, sort_order) VALUES ('Waste & Recycling', 'Kerbside collections, bulky waste, recycling', 10) RETURNING id INTO v_cat;
  INSERT INTO property.kb_category (name, description, sort_order) VALUES ('Rates & Payments', 'Rates notices, payment options, hardship', 20);
  INSERT INTO property.kb_article (article_number, title, slug, category_id, summary, internal_body, external_body, tags, status, published_at)
  VALUES ('KB0001', 'Booking a bulky waste collection', 'booking-a-bulky-waste-collection', v_cat,
    'How residents book a kerbside bulky/hard waste collection and what’s included.',
    '<h2>Bulky waste — staff procedure</h2><p>Each property receives <b>2 free bulky collections per financial year</b>. Beyond that an over-limit fee applies (raised to AR automatically). Verify the property against the customer record, confirm items are on the accepted list, and set the collection day from the available calendar. Escalate hazardous materials (asbestos, gas bottles) — these are <b>not</b> accepted.</p><ul><li>Free entitlement: 2 / FY</li><li>Over-limit fee billed to the ratepayer</li><li>Items must be kerbside by 6am on the collection day</li></ul>',
    '<h2>Booking a bulky waste collection</h2><p>You can book <b>two free bulky waste collections</b> each financial year. Place your items neatly on the kerb by <b>6am</b> on your collection day.</p><p><b>Accepted:</b> furniture, whitegoods, mattresses. <b>Not accepted:</b> hazardous materials, building waste, tyres.</p><p>Book online or call the customer service centre.</p>',
    'waste,bulky,collection,kerbside,booking', 'published', now());
  INSERT INTO property.kb_article (article_number, title, slug, summary, internal_body, external_body, tags, status, published_at)
  VALUES ('KB0002', 'Paying your rates', 'paying-your-rates',
    'Payment options for rates and how to apply for a payment arrangement.',
    '<h2>Rates payment — staff notes</h2><p>Options: BPAY, Australia Post, direct debit, in person. For hardship, direct the ratepayer to the financial hardship policy and log a service request to the Rates team. Do not commit to waiving interest — that is a delegated decision.</p>',
    '<h2>Paying your rates</h2><p>You can pay your rates by BPAY, at any Australia Post outlet, by direct debit, or in person at the customer service centre.</p><p>Having trouble paying? We can help — ask us about a payment arrangement.</p>',
    'rates,payment,bpay,direct debit,hardship', 'published', now());
END $$;
