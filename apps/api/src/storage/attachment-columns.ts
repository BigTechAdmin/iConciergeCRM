/* =============================================================================
 * EVERY PLACE IN LGERP WHERE AN UPLOADED FILE IS STORED.
 *
 * One list, used by five things that must never disagree with each other:
 *
 *   • the encryption sweep      (attachment-crypto.service.ts)
 *   • the relocation            (attachment-relocation.service.ts)
 *   • the consistency check     (attachment-consistency.service.ts)
 *   • records metadata          (records/record-metadata.service.ts)
 *   • the EDRMS export          (records/export/records-export.service.ts)
 *
 * They used to be one list in one file because there was one consumer. Three
 * copies of it would be three chances for a table to be encrypted but never
 * relocated, or relocated but never checked — and the failure would be silent in
 * every direction. It was found the same way the encryption pass found these
 * columns in the first place: `grep -rn bytea db/migrations`.
 *
 * The fourth consumer joined for exactly the same reason. An EDRMS accepts
 * RECORDS, not files, and a record needs a title, a document date, a
 * classification and a container (db/migrations/0214_record_metadata.sql). If
 * that were wired at each of the ten write sites by hand, the eighth blob column
 * would be encrypted, relocated, checked — and undescribed, which is the one
 * defect that cannot be repaired afterwards by running something. So the
 * `records` spec below lives HERE: a new blob column gets records metadata by
 * appearing in this list, not by anyone remembering.
 *
 * The fifth — the export that hands the corpus to a real EDRMS — started life
 * with its own map of these same tables, keyed by 'property.venue_booking|
 * insurance_doc' strings, because the two halves of the EDRMS work were written
 * by different hands. That is the fifth chance for the eighth blob column to be
 * encrypted, relocated, checked and described, and then EXPORTED BY NOBODY —
 * which reads, from the outside, as a complete export that silently omits a
 * register. So what that map held is here now: `nameCol`, `mimeCol`,
 * `checksumCol` and `recordKeySql` below. The export enumerates nothing.
 *
 * `table` and `column` are not labels. They are the AAD identity that binds a
 * file's ciphertext to the row it belongs to, so these strings must match what
 * the WRITING code passes to sealBlob exactly. A mismatch surfaces as "the
 * encryption tag does not verify", not as a typo.
 * ===========================================================================*/

/** Where the bytes may live outside the database, for a column that supports it. */
export interface ExternalSpec {
  /** 'database' | 'filesystem' | 'object_store' */
  storageCol: string;
  /** The key within that store. */
  keyCol: string;
  /** Which key an EXTERNAL object is sealed under — a bytea can be asked by
   *  reading its first seventeen bytes; an object in a bucket cannot. */
  sealedCol: string;
}

/**
 * HOW THIS COLUMN'S FILES BECOME RECORDS.
 *
 * Everything the metadata capture and the backfill need to describe a file
 * WITHOUT the write site having to remember any of it. The two paths use the
 * same SQL: an officer's upload passes one row id, the backfill passes five
 * hundred, and neither can therefore describe a document differently from the
 * other — which is the whole reason it is one query and not two code paths.
 *
 * Absent on a column that is deliberately NOT a record of its own. See
 * `thumb_data`.
 */
export interface RecordsSpec {
  /**
   * The register these documents belong to, when the table serves exactly one.
   * Used only as the fallback for a row whose `contextSql` returns no register
   * (a polymorphic table with an unexpected entity code) so that a document can
   * never land with no register at all — `record_metadata.register_code` is
   * NOT NULL and, more to the point, a register is what chooses the class.
   */
  register: string;
  /** What a person calls a document from this column, for a composed title. */
  registerLabel: string;
  /**
   * Given `$1::uuid[]` of row ids, ONE ROW PER ID with everything a record needs
   * that the row itself can answer:
   *
   *   id, register, document_type, file_name, reference, subject,
   *   document_date, marking
   *
   * `reference` is the BUSINESS reference (property number, booking number) and
   * becomes the EDRMS container. `subject` is what a person would recognise the
   * record by (an address, an event name) and goes in the composed title.
   * `marking` is the marking the ROW implies; a class-map marking overrides it.
   *
   * The blob table is aliased `t`.
   */
  contextSql: string;
  /**
   * WHICH BUSINESS RECORD THIS FILE HANGS OFF — two SQL expressions on `t`.
   *
   * `registerSql` gives the register code (folded through
   * `disposal.normalise_register` where the column is polymorphic, so
   * 'assessment' and 'rate_assessment' are ONE register here exactly as they are
   * in records/record-registers.ts) and `recordIdSql` the id of the record
   * within it.
   *
   * WHY IT IS HERE AND NOT ON THE SCREEN THAT NEEDS IT.
   * "What are the documents of THIS service request / THIS development
   * application / THIS rate assessment, and what is each one sentenced under" is
   * asked by the records panel on every business record. Written by hand at each
   * screen it would be six different joins by six different hands, and the
   * SEVENTH blob column would simply not appear on its record's screen — with
   * nothing at all to say so, because a panel showing "no documents" looks
   * exactly like a record that has none. That is the failure `records` was added
   * to this file to prevent, one level up.
   *
   * The same pair is what migration 0225's `disposal.record_type_of` resolves in
   * SQL, so that a register with no record TYPE is still mappable. Those arms
   * are this field spelled for the database, and db/registercoveragetest.js
   * asserts the two agree for every column here — a blob column cannot be
   * reachable from one and invisible to the other.
   */
  owner: { registerSql: string; recordIdSql: string };
  /**
   * "This row actually holds a file", as a predicate on `t`, for the backfill.
   *
   * NOT `data IS NOT NULL`. That was the wrong question the moment bytes could
   * live on a share: a row whose file is on the share has a NULL column and a
   * file, and describing only the ones still in the database would have quietly
   * left every relocated document out of the register. The same trap the
   * `hasFile` columns on hr_document fell into (see org.service.ts).
   */
  presentSql: string;
}

export interface BlobColumn {
  table: string;
  column: string;
  /** Absent = this column is database-only, deliberately. See `thumb_data`. */
  external?: ExternalSpec;
  /** The column holding the plaintext byte count, when the table records one.
   *  Used by the consistency check to notice a file that is present but wrong. */
  sizeCol?: string;
  /** The `kind` segment of a storage key — how files are grouped in the store,
   *  so an operator looking at a share can tell a resident photo from an HR
   *  document without opening either. */
  kind: string;
  label: string;

  /* ---------------------------------------------------------------------------
   * WHAT THE ROW BESIDE THE BYTES IS ACTUALLY CALLED.
   *
   * These tables do not agree with each other and never will: `property
   * .attachment` came from the migration work with `file_name` / `mime_type` /
   * `checksum_sha256`, the five newer tables were written with `filename` /
   * `content_type` and no checksum at all, and a venue booking keeps its
   * certificate in `insurance_doc` beside `insurance_doc_name`. Anything that
   * hands one of these files to a PERSON — today the EDRMS export, tomorrow
   * whatever serves a document by name — has to know which. Required, not
   * optional, so the eighth blob column cannot be added without answering it.
   * ------------------------------------------------------------------------ */
  /** The column holding the name the file was uploaded under. */
  nameCol: string;
  /** The declared content type, where the table records one. */
  mimeCol?: string;
  /** A SHA-256 the row already carries. Only property.attachment has one;
   *  everywhere else a consumer computes one and says that it did. */
  checksumCol?: string;

  /* ---------------------------------------------------------------------------
   * WHAT THE FILE VIEW HAS TO PRINT BESIDE THE NAME.
   *
   * "Everything on this file" is a list a person reads, and a list of file names
   * with nothing else on it is not a file — it is a directory listing. An officer
   * answering "what did we have on the 3rd of March" needs WHEN each document
   * arrived and WHO put it there, and needs to be able to open it.
   *
   * These three are REQUIRED, and `raisedByCol` / `downloadPath` are required as
   * `string | null` rather than optional, for the reason `notARecord` exists
   * further down: silence must not mean "there isn't one". A venue hire
   * certificate genuinely has no uploader column and genuinely has no route that
   * serves it — the file view says so, in place, instead of quietly dropping the
   * column or drawing a link that 404s. The eighth blob column cannot be added
   * without answering all three.
   * ------------------------------------------------------------------------ */
  /** When the file arrived, as a column on the blob table. */
  raisedAtCol: string;
  /** The platform.app_user who put it there, or null where the table records
   *  nobody. */
  raisedByCol: string | null;
  /**
   * The authenticated staff route that serves these bytes, with `:id` standing
   * for the row id — '/api/attachments/:id/download'. null where no route serves
   * this column, and then the file view names the document and says where it
   * lives rather than offering a link that cannot work.
   */
  downloadPath: string | null;

  /**
   * The dataset-18 natural key for this row, as a SQL fragment producing
   * `record_type` and `record_key`, with the blob table aliased `t`.
   *
   * It is here rather than in the export because it is a fact about the TABLE,
   * not about exporting: it is what makes an export re-importable through
   * migration/loaders.ts, and the spelling has to match that loader's
   * DOCUMENT_TARGETS. Absent on the columns dataset 18 does not write — a waste
   * booking photograph has no manifest row to hang off, and saying so with an
   * absent field is honest where inventing a key would not be.
   */
  recordKeySql?: string;

  /** How this column's files are described as records. Absent = not a record,
   *  and then `notARecord` MUST say why. See RecordsSpec and `thumb_data`. */
  records?: RecordsSpec;
  /**
   * Why this column's files are deliberately not records of their own.
   *
   * Exactly one of `records` and `notARecord` is present on every entry, and the
   * point of demanding the second one is that SILENCE STOPS MEANING "NOT A
   * RECORD". Without it, a new blob column added by someone who simply had not
   * got to the metadata yet would look exactly like the thumbnail: skipped by
   * the records capture and skipped by the export, both without a word. With it,
   * the export reports the column by name as unfiled (UNDECIDED_COLUMNS below)
   * and the records suite fails.
   */
  notARecord?: string;
}

/** A blob column whose files ARE records — the shape every records consumer
 *  actually works in, so nobody has to write the intersection out by hand. */
export type RecordColumn = BlobColumn & { records: RecordsSpec };

/**
 * Deliberately NOT here: platform.council_logo. It is the council's own crest,
 * shown to the public on the resident app's sign-in screen and served with an
 * ETag so browsers cache it. It is one row per council, replaced by upsert, and
 * it is already public — there is nothing to encrypt, nothing to relocate and
 * nothing that grows.
 */
export const BLOB_COLUMNS: BlobColumn[] = [
  {
    table: 'property.sr_attachment', column: 'data', kind: 'sr',
    label: 'Service request photos and documents', sizeCol: 'byte_size',
    nameCol: 'filename', mimeCol: 'content_type',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    downloadPath: '/api/sr/attachments/:id',
    external: { storageCol: 'storage', keyCol: 'storage_key', sealedCol: 'storage_sealed' },
    records: {
      register: 'service_request', registerLabel: 'Service request',
      // `is_public` is the flag that decides whether a resident is shown this
      // photo on their own request, so it is the honest source of the marking.
      // Everything else is 'council' — internal until somebody says otherwise.
      contextSql: `
        SELECT t.id,
               'service_request'::text                       AS register,
               NULL::text                                    AS document_type,
               t.filename                                    AS file_name,
               s.reference_number                            AS reference,
               COALESCE(NULLIF(s.location_text, ''), p.formatted_address, s.reference_number) AS subject,
               t.created_at::date                            AS document_date,
               CASE WHEN t.is_public THEN 'public' ELSE 'council' END AS marking
          FROM property.sr_attachment t
          JOIN property.service_request s ON s.id = t.request_id
          LEFT JOIN property.property   p ON p.id = s.property_id
         WHERE t.id = ANY($1::uuid[])`,
      // Every photograph and document on a request hangs off the request.
      owner: { registerSql: `'service_request'`, recordIdSql: `t.request_id` },
      presentSql: `(t.data IS NOT NULL OR t.storage_key IS NOT NULL)`,
    },
  },
  {
    // ---------------------------------------------------------------------
    // THE ONE THAT STAYS IN THE DATABASE, AND WHY.
    //
    // A thumbnail is read on EVERY render of every list card — the resident's
    // "my requests" screen inlines up to six of them in the one query that draws
    // the page. Put them on a share and that single query becomes a query plus
    // six round trips to an NFS mount or an S3 bucket, on the mobile path, which
    // is the path that matters most. The screen would get slow in a new way
    // instead of the old one.
    //
    // They are also BOUNDED, which is the property that decides it. The CHECK
    // constraint caps a thumbnail at 65,600 bytes, so a hundred thousand of them
    // is about 6 GB even at the ceiling — against hundreds of gigabytes of
    // originals. External storage exists to stop unbounded growth swamping the
    // nightly dump. That argument simply does not apply to a column with a
    // 64 KB ceiling on it.
    //
    // So the PHOTOGRAPH may live on a share; its thumbnail does not. Both are
    // encrypted on the same terms — they are the same picture — each under its
    // own column name in the AAD so one can never be substituted for the other.
    // ---------------------------------------------------------------------
    table: 'property.sr_attachment', column: 'thumb_data', kind: 'sr-thumb',
    label: 'Service request list thumbnails (database only, by design)',
    nameCol: 'filename', mimeCol: 'content_type',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    // No route serves a thumbnail on its own: it is a rendering of the
    // photograph above, and the photograph is what a person opens.
    downloadPath: null,
    // ---------------------------------------------------------------------
    // NO `records` SPEC, AND THAT IS THE POINT.
    //
    // A thumbnail is not a second record. It is a 64 KB copy of the SAME
    // photograph the `data` column above already holds, made so a list can be
    // drawn in one query — same photo, same event, same disposal. Giving it its
    // own record_metadata row would double the count of every register that
    // carries photos, hand a records officer two rows to describe for one
    // picture, and — the part that actually matters — export TWO records to the
    // EDRMS where the council has one, so a later disposal would destroy one
    // copy of a photograph and leave the other.
    //
    // It is still sealed under its own column name in the AAD (above), because
    // that is about substitution, which is a different question from custody.
    //
    // Said as a FIELD as well as in prose, because the prose is not readable by
    // the export: with `notARecord` set, this column is a decision somebody made
    // rather than a column somebody forgot, and the next one added without
    // either field is reported by name instead of quietly vanishing from the
    // corpus. See UNDECIDED_COLUMNS.
    // ---------------------------------------------------------------------
    notARecord:
      'A thumbnail is a 64 KB rendering of the photograph in property.sr_attachment.data, not a second record. '
      + 'Exporting it would put two records in an EDRMS where the council has one document, and a later disposal '
      + 'would then destroy one copy of a photograph and leave the other.',
  },
  {
    table: 'property.attachment', column: 'content', kind: 'doc',
    label: 'Record attachments (hardship, permits, planning, property files)', sizeCol: 'byte_size',
    nameCol: 'file_name', mimeCol: 'mime_type', checksumCol: 'checksum_sha256',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    downloadPath: '/api/attachments/:id/download',
    external: { storageCol: 'storage', keyCol: 'storage_path', sealedCol: 'storage_sealed' },
    // The only blob column migration dataset 18 writes, so the only one with a
    // manifest key to go back to. The three registers match DOCUMENT_TARGETS in
    // migration/loaders.ts exactly — that correspondence IS the round trip.
    // `rate_assessment` is spelled `assessment` on the manifest because that is
    // what the loader's lookup accepts, and an index the importer cannot map is
    // not a round trip.
    recordKeySql: `
      CASE t.entity_code WHEN 'rate_assessment' THEN 'assessment' ELSE t.entity_code END AS record_type,
      CASE t.entity_code
        WHEN 'property'        THEN (SELECT p.property_number   FROM property.property p        WHERE p.id = t.record_id)
        WHEN 'rate_assessment' THEN (SELECT a.assessment_number FROM property.rate_assessment a WHERE a.id = t.record_id)
        WHEN 'customer'        THEN (SELECT c.customer_number   FROM property.customer c        WHERE c.id = t.record_id)
      END AS record_key`,
    records: {
      // THE POLYMORPHIC ONE. Three services write into this table (the generic
      // attachments service, the property screen and the document migration
      // loader) and `entity_code` is what says which register the file belongs
      // to — so the register comes out of the row rather than out of the spec,
      // and `register` here is only the fallback for an entity code nothing
      // recognises. RecordMetadataService.normaliseRegister folds the aliases
      // ('assessment' → 'rate_assessment', 'da' → 'planning_application').
      register: 'property', registerLabel: 'Record attachment',
      // `field_code` is the council's OWN filing category as an officer or a
      // cutover manifest typed it ("Section 10.7 Certificate", "Hardship").
      // That is precisely the second half of the classification key, and it is
      // already being collected — which is why classification can be derived
      // rather than asked for.
      //
      // The joins cover the registers that carry a business reference worth
      // putting in front of a records officer. An entity code with no join
      // here (hardship_application, planning) gets a NULL reference and falls
      // back to its file name in the composed title — thin, but honest, and one
      // more LEFT JOIN is all it takes to improve.
      //
      // THE REGISTER COMES OUT OF THE FILE, NOT OUT OF `entity_code`. Once a
      // document can be raised on a PART of a file — a referral, a submission, an
      // inspection — `entity_code` is 'da_referral', and describing it under a
      // register of that name would put it in a register no council has ever been
      // offered a mapping for. `records.file_of` (migration 0226) walks it up to
      // the development application it is actually on, and normalises the
      // spellings on the way, so 'da', 'development_application' and
      // 'planning_application' land in one register exactly as before. This is
      // the same walk attachments.service.ts makes on the capture path — the two
      // paths MUST describe a document identically, which is the whole reason
      // this SQL is shared rather than written at each write site.
      contextSql: `
        SELECT t.id,
               (SELECT f.file_entity
                  FROM records.file_of(t.entity_code::text, t.record_id) f) AS register,
               t.field_code::text                            AS document_type,
               t.file_name                                   AS file_name,
               COALESCE(p.property_number, pc.parcel_number, ra.assessment_number,
                        cu.customer_number, pm.permit_number, ast.asset_number,
                        ari.invoice_number, api.bill_number, pct.bank_ref, glj.journal_number, jb.job_number,
                        pr.req_number, po.po_number, pt.tender_number, pcn.contract_number,
                        -- The three registers. Each record has a reference of its
                        -- own, which is what a records officer recognises an
                        -- interment or a lease file by.
                        cint.reference, crt.reference, lag.reference, ldoc.reference,
                        pag.reference, csec.security_number, cga.reference, sga.reference) AS reference,
               COALESCE(p.formatted_address, pc.formatted_title, ra.assessment_number,
                        NULLIF(TRIM(COALESCE(cu.full_name, cu.business_name, '')), ''),
                        pm.permit_number, ast.name,
                        -- A finance document is read by the party and the money,
                        -- which is what a records officer has to recognise it by:
                        -- "Supplier bill BILL000021 — Hunter Civil Works" and not
                        -- a file name somebody typed.
                        NULLIF(TRIM(COALESCE(ard.name, '')), ''),
                        NULLIF(TRIM(COALESCE(apc.name, '')), ''),
                        NULLIF(TRIM(COALESCE(pct.supplier, '')), ''),
                        NULLIF(TRIM(COALESCE(jb.name, '')), ''),
                        NULLIF(TRIM(COALESCE(glj.narration, '')), ''),
                        NULLIF(TRIM(COALESCE(pr.title, '')), ''),
                        NULLIF(TRIM(COALESCE(poc.name, '')), ''),
                        NULLIF(TRIM(COALESCE(pt.title, '')), ''),
                        NULLIF(TRIM(COALESCE(pcn.title, '')), ''),
                        -- An interment file is recognised by WHO IS IN THE GRAVE
                        -- and nothing else will do: a records officer looking for
                        -- the certificate of disposal for a named person cannot
                        -- find it by a plot number they do not have.
                        NULLIF(TRIM(COALESCE(cint.deceased_name, '')), ''),
                        NULLIF(TRIM(COALESCE(crt.holder_name, '')), ''),
                        NULLIF(TRIM(COALESCE(lag.title, '')), ''),
                        NULLIF(TRIM(COALESCE(ldoc.title, '')), ''),
                        NULLIF(TRIM(COALESCE(pag.title, '')), ''),
                        NULLIF(TRIM(COALESCE(csec.issuer, '')), ''),
                        NULLIF(TRIM(COALESCE(cga.project_title, '')), ''), NULLIF(TRIM(COALESCE(sga.club_name, '')), ''))  AS subject,
               -- The date ON the document when the cutover supplied one; only
               -- then the upload date. See 0213 and the header of 0214.
               COALESCE(t.document_date, t.created_at::date)  AS document_date,
               -- A hardship application carries income statements and medical
               -- certificates, and a customer file carries whatever a resident
               -- has sent in. Those are confidential by default; the rest of
               -- this table is ordinary council business.
               CASE WHEN t.entity_code IN ('customer','hardship_application')
                    THEN 'confidential'
                    /* AN INTERMENT FILE holds a death certificate and a
                       certificate of disposal, and a LEGAL DOCUMENT file can be
                       a court order or a deed under negotiation. Both are
                       confidential by default for the same reason a customer
                       file is: what is in them is not ordinary council business
                       that any officer has a reason to open. */
                    WHEN t.entity_code IN ('cemetery_interment','legal_document','contribution_security')
                    THEN 'confidential'
                    ELSE 'council' END                        AS marking
          FROM property.attachment t
          LEFT JOIN property.property        p   ON t.entity_code = 'property'             AND p.id  = t.record_id
          LEFT JOIN property.parcel          pc  ON t.entity_code = 'parcel'               AND pc.id = t.record_id
          LEFT JOIN property.rate_assessment ra  ON t.entity_code IN ('rate_assessment','assessment') AND ra.id = t.record_id
          LEFT JOIN property.customer        cu  ON t.entity_code = 'customer'             AND cu.id = t.record_id
          LEFT JOIN property.permit          pm  ON t.entity_code = 'permit'               AND pm.id = t.record_id
          LEFT JOIN property.asset           ast ON t.entity_code = 'asset'                AND ast.id = t.record_id
          -- Finance and procurement. Each document is referenced by the number on
          -- the record and described by the other party to it, so the second join
          -- on each line is to the debtor, the creditor or the contractor.
          LEFT JOIN property.ar_invoice      ari ON t.entity_code = 'ar_invoice'           AND ari.id = t.record_id
          LEFT JOIN property.ar_debtor       ard ON ard.id = ari.debtor_id
          LEFT JOIN property.ap_invoice      api ON t.entity_code = 'ap_invoice'           AND api.id = t.record_id
          LEFT JOIN property.ap_creditor     apc ON apc.id = api.creditor_id
          LEFT JOIN property.pcard_txn       pct ON t.entity_code = 'pcard_txn'            AND pct.id = t.record_id
          LEFT JOIN property.job             jb  ON t.entity_code = 'job'                  AND jb.id = t.record_id
          LEFT JOIN property.gl_journal      glj ON t.entity_code = 'gl_journal'           AND glj.id = t.record_id
          LEFT JOIN property.purchase_requisition pr ON t.entity_code = 'purchase_requisition' AND pr.id = t.record_id
          LEFT JOIN property.purchase_order  po  ON t.entity_code = 'purchase_order'       AND po.id = t.record_id
          LEFT JOIN property.ap_creditor     poc ON poc.id = po.creditor_id
          LEFT JOIN property.procurement_tender pt ON t.entity_code = 'procurement_tender' AND pt.id = t.record_id
          LEFT JOIN property.procurement_contract pcn ON t.entity_code = 'procurement_contract' AND pcn.id = t.record_id
          LEFT JOIN property.planning_agreement   pag ON t.entity_code = 'planning_agreement'   AND pag.id = t.record_id
          LEFT JOIN property.contribution_security csec ON t.entity_code = 'contribution_security' AND csec.id = t.record_id
          -- A community grant application file (build 42).
          LEFT JOIN property.cgrant_application cga ON t.entity_code = 'grant_application' AND cga.id = t.record_id
          -- A club's seasonal sportsground application (build 43).
          LEFT JOIN property.sg_application sga ON t.entity_code = 'sg_application' AND sga.id = t.record_id
          -- The three registers, migration 0305.
          LEFT JOIN property.cemetery_interment cint ON t.entity_code = 'cemetery_interment' AND cint.id = t.record_id
          LEFT JOIN property.cemetery_right     crt  ON t.entity_code = 'cemetery_right'     AND crt.id  = t.record_id
          LEFT JOIN property.lease_agreement    lag  ON t.entity_code = 'lease_agreement'    AND lag.id  = t.record_id
          LEFT JOIN property.legal_document     ldoc ON t.entity_code = 'legal_document'     AND ldoc.id = t.record_id
         WHERE t.id = ANY($1::uuid[])`,
      // THE POLYMORPHIC ONE, so the register comes out of the ROW and is folded
      // exactly as normaliseRegister folds it in TypeScript — otherwise a rate
      // notice filed under 'assessment' and one filed under 'rate_assessment'
      // would be two registers on the mapping screen and a council would fill in
      // one of them and believe it had finished.
      owner: { registerSql: `disposal.normalise_register(t.entity_code::text)`, recordIdSql: `t.record_id` },
      presentSql: `(t.content IS NOT NULL OR t.storage_path IS NOT NULL)`,
    },
  },
  {
    table: 'property.hr_document', column: 'data', kind: 'hr',
    label: 'HR, WHS and timesheet documents', sizeCol: 'byte_size',
    nameCol: 'filename', mimeCol: 'content_type',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    downloadPath: '/api/org/documents/:id',
    external: { storageCol: 'storage', keyCol: 'storage_key', sealedCol: 'storage_sealed' },
    records: {
      // The second polymorphic table, and the most sensitive pile of files in
      // the system after the resident photographs: employment contracts,
      // medical certificates, disciplinary records, WHS incident evidence.
      // Every one of them is 'confidential' whatever the class map says by
      // default — a class-map marking can still raise it, and the map is where
      // a council raises the ones that are closed-session.
      register: 'hr_employee', registerLabel: 'Personnel document',
      contextSql: `
        SELECT t.id,
               t.entity_code                                 AS register,
               t.doc_type                                    AS document_type,
               t.filename                                    AS file_name,
               COALESCE(e.employee_number, po.position_number, wi.reference,
                        te.week_ending::text)                AS reference,
               COALESCE(NULLIF(TRIM(COALESCE(e.preferred_name, e.first_name, '') || ' ' || COALESCE(e.last_name, '')), ''),
                        po.title, wi.location,
                        'Week ending ' || te.week_ending::text) AS subject,
               t.created_at::date                            AS document_date,
               'confidential'::text                          AS marking
          FROM property.hr_document t
          LEFT JOIN property.employee     e  ON t.entity_code = 'employee'     AND e.id  = t.record_id
          LEFT JOIN property.position     po ON t.entity_code = 'position'     AND po.id = t.record_id
          LEFT JOIN property.whs_incident wi ON t.entity_code = 'whs_incident' AND wi.id = t.record_id
          LEFT JOIN property.timesheet    te ON t.entity_code = 'timesheet'    AND te.id = t.record_id
         WHERE t.id = ANY($1::uuid[])`,
      // 'employee' and 'position' are bare words that would read as registers of
      // the whole system; normalise_register folds them to hr_employee and
      // hr_position, the same way record-registers.ts does.
      owner: { registerSql: `disposal.normalise_register(t.entity_code::text)`, recordIdSql: `t.record_id` },
      /**
       * A document ROW with no file is legitimate here — a record created
       * before the scan arrives (see org.service.ts) — and there is nothing to
       * describe until the file exists. `storage_key` is checked as well as
       * `data`, or every relocated personnel file would be left undescribed.
       */
      presentSql: `(t.data IS NOT NULL OR t.storage_key IS NOT NULL)`,
    },
  },
  {
    table: 'property.waste_attachment', column: 'data', kind: 'waste',
    label: 'Waste booking photos', sizeCol: 'byte_size',
    nameCol: 'filename', mimeCol: 'content_type',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    downloadPath: '/api/waste/attachments/:id',
    external: { storageCol: 'storage', keyCol: 'storage_key', sealedCol: 'storage_sealed' },
    records: {
      register: 'waste_booking', registerLabel: 'Waste booking',
      contextSql: `
        SELECT t.id,
               'waste_booking'::text                         AS register,
               NULL::text                                    AS document_type,
               t.filename                                    AS file_name,
               b.booking_number                              AS reference,
               COALESCE(NULLIF(b.location_text, ''), p.formatted_address, b.booking_number) AS subject,
               t.created_at::date                            AS document_date,
               -- is_public here is what puts a photo on the iWasteless
               -- noticeboard, which every signed-in resident can see. A photo
               -- that is already shown to the public is marked as public.
               CASE WHEN t.is_public THEN 'public' ELSE 'council' END AS marking
          FROM property.waste_attachment t
          JOIN property.waste_booking b ON b.id = t.booking_id
          LEFT JOIN property.property p ON p.id = b.property_id
         WHERE t.id = ANY($1::uuid[])`,
      owner: { registerSql: `'waste_booking'`, recordIdSql: `t.booking_id` },
      presentSql: `(t.data IS NOT NULL OR t.storage_key IS NOT NULL)`,
    },
  },
  {
    table: 'property.kb_attachment', column: 'data', kind: 'kb',
    label: 'Knowledge base attachments', sizeCol: 'byte_size',
    nameCol: 'filename', mimeCol: 'content_type',
    raisedAtCol: 'created_at', raisedByCol: 'uploaded_by',
    downloadPath: '/api/kb/attachments/:id',
    external: { storageCol: 'storage', keyCol: 'storage_key', sealedCol: 'storage_sealed' },
    records: {
      register: 'knowledge_base', registerLabel: 'Knowledge base',
      contextSql: `
        SELECT t.id,
               'knowledge_base'::text                        AS register,
               NULL::text                                    AS document_type,
               t.filename                                    AS file_name,
               a.article_number                              AS reference,
               a.title                                       AS subject,
               t.created_at::date                            AS document_date,
               CASE WHEN t.is_public THEN 'public' ELSE 'council' END AS marking
          FROM property.kb_attachment t
          JOIN property.kb_article a ON a.id = t.article_id
         WHERE t.id = ANY($1::uuid[])`,
      owner: { registerSql: `'knowledge_base'`, recordIdSql: `t.article_id` },
      presentSql: `(t.data IS NOT NULL OR t.storage_key IS NOT NULL)`,
    },
  },
  {
    table: 'property.venue_booking', column: 'insurance_doc', kind: 'venue',
    label: 'Venue hire certificates of currency',
    nameCol: 'insurance_doc_name', mimeCol: 'insurance_doc_type',
    // The row IS the booking, so `created_at` is when the BOOKING was made
    // rather than when the certificate arrived — the honest date this table can
    // give, and the only one it has. Nobody is recorded as having uploaded it
    // and no route serves it, so both say so.
    raisedAtCol: 'created_at', raisedByCol: null, downloadPath: null,
    external: { storageCol: 'insurance_storage', keyCol: 'insurance_storage_key', sealedCol: 'insurance_storage_sealed' },
    records: {
      // The one blob column whose row is not an attachment row: the record IS
      // the booking, and the file hangs off it. So `presentSql` matters more
      // here than anywhere else — every booking is a row in this table and only
      // a minority of them carry a certificate. Describing all of them would
      // put thousands of empty records in front of a records officer.
      register: 'venue_booking', registerLabel: 'Venue hire',
      contextSql: `
        SELECT t.id,
               'venue_booking'::text                         AS register,
               'Certificate of currency'::text               AS document_type,
               COALESCE(t.insurance_doc_name, 'certificate') AS file_name,
               t.booking_number                              AS reference,
               COALESCE(NULLIF(t.event_name, ''), v.name, t.booking_number) AS subject,
               COALESCE(t.start_at::date, t.created_at::date) AS document_date,
               'council'::text                               AS marking
          FROM property.venue_booking t
          LEFT JOIN property.venue v ON v.id = t.venue_id
         WHERE t.id = ANY($1::uuid[])`,
      // The record IS the booking here, so the owning record is the row itself.
      owner: { registerSql: `'venue_booking'`, recordIdSql: `t.id` },
      presentSql: `(t.insurance_doc IS NOT NULL OR t.insurance_storage_key IS NOT NULL)`,
    },
  },
  {
    /* =====================================================================
     * WHAT TRAVELLED OUT WITH AN EMAIL TO A RESIDENT.
     *
     * The eighth blob column, and the first one that arrived WITHOUT being a
     * record of anything. Migration 0276 built the sent-message archive so a
     * council can answer "what did you send me" exactly rather than from a
     * four-thousand-character paraphrase, and it kept the attachment bytes
     * because every one of them is generated at send time from live data and is
     * stored nowhere else: a statement of account showing the balance as it stood
     * in March, a tax invoice, a dunning notice, a certificate, a calendar
     * invite. A remittance advice the resident still has and the council no
     * longer does is a real failure mode.
     *
     * It arrived bounded by SENT_MESSAGE_RETENTION_DAYS (default ≈ 7 years) and
     * covered by the erasure plan — and SENTENCED BY NOTHING. That is the defect
     * this entry closes, and the rule this product holds itself to is that a
     * document nobody can sentence is a defect rather than an oversight: it is
     * why `gov_report` became a register, and the sent-message service wrote down
     * exactly what it needed in its own header rather than leaving it to be
     * noticed. Appearing here puts these bytes into the encryption sweep, the
     * relocation check, the consistency check, the records metadata, the
     * classification map and the EDRMS export at once, which is the whole point
     * of this file being one list.
     *
     * ---- WHY THE BODY IS NOT HERE, STATED SO IT IS NOT A SILENCE ---------
     *
     * `property.sent_message_part.content` is the message itself — the words the
     * resident read — and it is not a blob column: it is `text`, deliberately, so
     * that `PrivacyService.finalSweep` can search it for a resident's identifiers
     * after an erasure (0276 measures the 18.7 MB that decision costs and says
     * why it is worth it). This list is "every place an uploaded FILE is stored",
     * and a text column is outside it in every consumer: the encryption sweep
     * reads a bytea's first four bytes, the relocation moves objects, the export
     * writes files. So the WORDING of a notice is described and disposed of by
     * the archive's own retention and by the erasure plan, and the ATTACHMENTS
     * are described and sentenced here. Both are reached; only one of them is
     * reached by this file, and that asymmetry is deliberate rather than
     * unfinished.
     *
     * ---- DATABASE-ONLY, AND WHY THAT IS NOT THE THUMBNAIL'S REASON -------
     *
     * No `external` spec, because the table has no storage / storage_key columns
     * to move bytes out to. That is a property of 0276's schema and not a
     * judgement made here, and it is bounded rather than unbounded:
     * SENT_MESSAGE_ATTACHMENT_MAX_BYTES (default 2,000,000 per MESSAGE) is a
     * ceiling on what is kept at all, over which the manifest is kept and
     * `omitted_reason` says so. The day a council's archive is large enough to
     * want a share, this entry gains three columns and an `external` spec and
     * every consumer follows without being edited — which is the reason the spec
     * is a field rather than an `if` somewhere.
     *
     * ---- THE COUNCIL'S CREST IS NOT A RECORD, AND THIS IS WHERE IT IS SAID -
     *
     * Every email this product sends carries the council's crest as an INLINE
     * part, attached at the one door in EmailService.send so the letterhead
     * renders. It is a row in this table with a `cid`, and 0276 already keeps it
     * off the staff screen for the same reason it is kept out of the register
     * here: "the council's logo listed as an attachment on every notice is
     * noise." Described as a record it would be forty thousand identical
     * record_metadata rows for one 40,000-recipient send, forty thousand rows in
     * front of a records officer, and forty thousand copies of one PNG in the
     * EDRMS export — each of which a later disposal would have to destroy
     * separately. `presentSql` excludes it: a `cid` part is part of the MESSAGE,
     * not a file the reader was sent. What a resident was meant to keep has no
     * `cid`, which is how MIME already spells that distinction.
     * ===================================================================== */
    table: 'property.sent_message_attachment', column: 'content', kind: 'sent',
    label: 'Files sent out with emails to residents', sizeCol: 'byte_length',
    nameCol: 'filename', mimeCol: 'content_type',
    /* The row carries a SHA-256 and it is deliberately NOT declared as
       `checksumCol`. Every consumer of that field reads it as `t.<col>` into a
       `checksum_sha256` text field for the EDRMS index, and property.attachment's
       is hex text; 0276 stores this one as `bytea`. Declaring it would put a
       Buffer where an index expects forty hex characters — worse than the absence,
       because the absence is the documented "a consumer computes one and says
       that it did". Converting the column is a migration for a different day. */
    // When the message was handed to the transport. The bytes and the row arrive
    // together, so this is exactly when the document existed. Nobody is recorded
    // as having attached it: it was generated by the sender, which is what
    // `raisedByCol: null` says rather than inventing a staff user.
    raisedAtCol: 'created_at', raisedByCol: null,
    /* NO ROUTE SERVES THESE BY ROW ID, and that is not an omission. The one route
       that serves them is
       GET /api/communications/:communicationId/message/attachments/:attachmentId,
       which is scoped through the timeline entry ON PURPOSE (see the header of
       communications.controller.ts): the permission that opens a stored email is
       the permission of the module that owns the record it hangs off, and the
       communication id is what carries that. `downloadPath` substitutes only the
       ROW id, so there is no honest template for it — and inventing a second,
       unscoped route so that this field could be filled in would be building a
       way round `customers.view` in order to tidy a data structure. The file view
       names the document and says where it lives, exactly as it does for a venue
       hire certificate. */
    downloadPath: null,
    records: {
      register: 'outgoing_correspondence', registerLabel: 'Outgoing correspondence',
      /* `document_type` is NULL, so every row falls to the register's own
         class-map row. The alternative considered was `m.event_key` — the
         catalogue key of the notice that produced the message — which would have
         let a council map "the rates dunning notice" separately from "the
         appointment confirmation". It is rejected for the same reason the register
         is not TYPED (see db/seed/0127): `event_key` is documented in
         communications/rendered-provenance.ts as a COURTESY that legitimately
         misses — for any wording that did not come from a message template, and
         for every message rendered in one process and sent from another after a
         queue hop, which is the whole fan-out. Half the archive would carry a
         type and half would not, with nothing on any screen to say which half a
         row was in.

         `subject` is the email's own subject line, because that is what a records
         officer looking at this register is actually trying to recognise, and it
         is the same string the council chose to put in front of the resident. On
         a message the retention sweep has already disposed of, the subject is
         gone and the date stands in for it — honest, and it stops a disposed stub
         being described as a document with no name at all. */
      contextSql: `
        SELECT t.id,
               'outgoing_correspondence'::text               AS register,
               NULL::text                                    AS document_type,
               COALESCE(NULLIF(t.filename, ''), 'attachment') AS file_name,
               -- The transport's own Message-ID, which is the one value that
               -- finds this message again in the council's mail server logs, and
               -- therefore the business reference a records officer would quote.
               COALESCE(NULLIF(m.message_id, ''), m.id::text) AS reference,
               COALESCE(NULLIF(m.subject, ''),
                        'Message sent ' || to_char(COALESCE(m.sent_at, m.attempted_at), 'DD Mon YYYY')) AS subject,
               COALESCE(m.sent_at, m.attempted_at)::date     AS document_date,
               -- Correspondence WITH a named resident about their own matter, and
               -- the archive is deliberately not de-identified. Descriptive only,
               -- like every marking in this file, and the conservative reading for
               -- the reason 0095 gives: being wrong this way costs an access
               -- request, being wrong the other way is a privacy breach.
               'confidential'::text                          AS marking
          FROM property.sent_message_attachment t
          JOIN property.sent_message m ON m.id = t.sent_message_id
         WHERE t.id = ANY($1::uuid[])`,
      // One register, one owner: the archived message the file travelled with.
      owner: { registerSql: `'outgoing_correspondence'`, recordIdSql: `t.sent_message_id` },
      /* "This row holds a file a resident was sent." Two exclusions, both real:
         a row whose bytes were never kept (over the per-message ceiling) or have
         been disposed of under the archive retention holds a MANIFEST and no
         file; and a `cid` part is the letterhead crest rather than a document.
         See the header above for why the crest matters more than it looks. */
      presentSql: `(t.content IS NOT NULL AND t.cid IS NULL)`,
    },
  },
];

/** Only the columns that can actually hold bytes outside the database. */
export const EXTERNAL_COLUMNS = BLOB_COLUMNS.filter((c) => c.external) as Array<BlobColumn & { external: ExternalSpec }>;

/** Only the columns whose files are RECORDS in their own right — everything but
 *  the thumbnail. Records metadata, the backfill AND the EDRMS export iterate
 *  this, so a column added above is described and exported without anybody
 *  editing any of them. */
export const RECORD_COLUMNS = BLOB_COLUMNS.filter((c) => c.records) as RecordColumn[];

/** Find a column's records spec by the (table, column) identity a write site
 *  already passes to sealBlob. Returns undefined for the thumbnail, which is
 *  how a caller learns "this one is not a record" without a second list. */
export function recordColumn(table: string, column: string): RecordColumn | undefined {
  return RECORD_COLUMNS.find((c) => c.table === table && c.column === column);
}

/**
 * Blob columns that say NOTHING about whether their files are records — neither
 * a `records` spec nor a `notARecord` reason.
 *
 * Empty today, and meant to stay empty: db/recordsexporttest.js fails if it is
 * not. It exists because the alternative to an empty list is an invisible one.
 * A column in this state is stored, encrypted, relocated and checked, and then
 * left out of both the register and the export without a word — a council would
 * discover it when an EDRMS migration finished and a whole register was missing
 * from it. So the export names these in its failure list instead, and whoever
 * added the column decides, in this file, which of the two it is.
 */
export const UNDECIDED_COLUMNS: BlobColumn[] = BLOB_COLUMNS.filter((c) => !c.records && !c.notARecord);

/** The binary envelope's magic, as a bytea literal, so counting can happen in
 *  PostgreSQL without shipping a single photograph to the API. */
export const MAGIC_SQL = `'\\x4c474231'::bytea`;
