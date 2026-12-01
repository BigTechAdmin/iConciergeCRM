import { Injectable, BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { IdentityRegistry, ResolvedIdentityProvider } from './identity.registry';

/* =============================================================================
 * RUNNING AN IDENTITY CHECK, AND DECIDING WHAT IT PROVED.
 *
 * =============================================================================
 * WHAT THIS SERVICE REFUSES TO DO
 * =============================================================================
 * It does not store the document number, the date of birth, the name as the
 * document spells it, or the address the provider returned. Those arrive, are
 * compared, and are discarded inside this one method. What is written down is
 * five booleans, the provider's reference, the last four characters of the
 * document and a sentence.
 *
 * That is not caution for its own sake. A parking permit register that also
 * held every applicant's licence number would be the single most attractive
 * thing in a council's database to steal, assembled for no reason beyond
 * habit — and a council does not need it. What a council needs to be able to
 * say, years later, is: on this date, this provider confirmed this person
 * against the issuing authority, under this reference.
 *
 * =============================================================================
 * AND THE ONE THING IT IS CAREFUL NOT TO CONCLUDE
 * =============================================================================
 * A verified identity is not proof of residency. It becomes proof only where
 * the provider checked an ADDRESS against a register that holds where somebody
 * lives — in practice the electoral roll — and only where the council has
 * actually bought that check and said so. Every other path leaves the identity
 * check as what it is: a strong answer to a different question, which makes the
 * document an officer then reads worth more, because the name on it is now a
 * verified name.
 * ===========================================================================*/

/** How long a pending check may sit before it is treated as never answered. */
const PENDING_MINUTES = 30;

@Injectable()
export class ParkingIdentityService {
  private readonly log = new Logger(ParkingIdentityService.name);
  constructor(
    private readonly tenant: TenantService,
    private readonly registry: IdentityRegistry,
  ) {}

  /**
   * What the resident's app asks before it draws anything: is there an
   * identity check available here at all, what will it ask for, and have they
   * already got one that still stands?
   */
  async offer(council: string, customerId: string) {
    const cfg = await this.registry.resolve(council);
    const current = await this.currentCheck(council, customerId);
    return {
      available: cfg.isActive && cfg.checksIdentity,
      provider: cfg.provider,
      providerName: cfg.descriptor.name,
      source: cfg.descriptor.source,
      askedOf: cfg.descriptor.askedOf,
      simulated: cfg.mode === 'simulator',
      /* WHETHER A SUCCESSFUL CHECK WOULD ALSO SETTLE THE ADDRESS, which is the
         thing the resident actually wants to know: it decides whether they are
         about to be finished or about to be asked for a lease. */
      provesAddress: cfg.checksAddress && cfg.addressProvesResidency,
      documentKinds: this.documentKinds(cfg),
      current,
      /* Said in the resident's terms, because "DVS_GATEWAY, capable: identity,
         address" is not a sentence anybody can act on. */
      explain: this.explain(cfg, current),
    };
  }

  /** The kinds a council's arrangement can actually check. */
  private documentKinds(cfg: ResolvedIdentityProvider) {
    if (!cfg.isActive || !cfg.checksIdentity) return [];
    const kinds: Array<{ code: string; name: string; hint: string; provesAddress?: boolean }> = [];
    if (cfg.provider === 'DVS_GATEWAY') {
      kinds.push(
        { code: 'driver_licence', name: 'NSW driver licence', hint: 'Checked against Transport for NSW. The commonest and the quickest.' },
        { code: 'passport', name: 'Australian passport', hint: 'Checked against the Department of Foreign Affairs and Trade.' },
        { code: 'medicare', name: 'Medicare card', hint: 'Checked against Services Australia.' },
      );
      if (cfg.checksAddress) {
        /* THE ONE THAT SETTLES BOTH QUESTIONS AT ONCE, and the reason this
           feature exists: a tenant is not in the rates record, and enrolment
           is compulsory, so the roll knows where they live. */
        kinds.push({
          code: 'electoral_roll',
          name: 'Your enrolment to vote',
          hint: 'Checked against the Australian Electoral Commission, which holds the address you are enrolled at. If you are enrolled at this property, this proves both who you are and that you live there, and you will not be asked for anything else.',
          provesAddress: cfg.addressProvesResidency,
        });
      }
    } else if (cfg.provider === 'DOCUMENT_SELFIE') {
      kinds.push({ code: 'document_selfie', name: 'A photo of your ID and of yourself', hint: 'The provider reads the document and matches it to your photograph.' });
    } else if (cfg.provider === 'SIMULATOR') {
      kinds.push({ code: 'simulated', name: 'A simulated check', hint: 'Nothing is sent anywhere. This exists so the council can see the screens before it has an identity arrangement.' });
    }
    return kinds;
  }

  private explain(cfg: ResolvedIdentityProvider, current: any): string {
    if (!cfg.isActive || !cfg.checksIdentity) {
      return 'This council does not check identity electronically, so your address is proved from its own records, from a document an officer reads, or from a code posted to the property.';
    }
    if (current?.status === 'verified') {
      return `Your identity was confirmed on ${this.longDate(current.checkedAt)} and that still stands${current.expiresAt ? ` until ${this.longDate(current.expiresAt)}` : ''}. You do not need to do it again.`;
    }
    if (cfg.mode === 'simulator') {
      return 'This council has not finished setting up identity checks, so this one is simulated: nothing is sent anywhere and nothing is proved. An officer will still read your documents.';
    }
    if (cfg.checksAddress && cfg.addressProvesResidency) {
      return `${cfg.descriptor.name} checks what you type against ${cfg.descriptor.source}. If you are enrolled to vote at this address, that confirms both who you are and that you live there, and the council will not need a document from you at all.`;
    }
    return `${cfg.descriptor.name} checks what you type against ${cfg.descriptor.source}. It confirms who you are. You will still need to show the council that you live at the property.`;
  }

  /** The most recent check that still stands, or null. */
  async currentCheck(council: string, customerId: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT id, provider, status, document_kind AS "documentKind", document_last4 AS "documentLast4",
              name_matched AS "nameMatched", dob_matched AS "dobMatched", address_matched AS "addressMatched",
              matched_property_id AS "matchedPropertyId", reference, detail,
              checked_at AS "checkedAt", expires_at AS "expiresAt"
         FROM property.parking_identity_check
        WHERE customer_id = $1 AND status = 'verified'
          AND (expires_at IS NULL OR expires_at > now())
        ORDER BY checked_at DESC LIMIT 1`, [customerId]);
    return row || null;
  }

  /**
   * RUN A CHECK.
   *
   * `dto` carries what the applicant typed. None of it is stored: it is used to
   * build the request, the answer is recorded, and the local variables go out
   * of scope. The one exception is the last four characters of the document
   * number, because a resident ringing to ask which licence they used has to be
   * told something and four characters identify a document to the person
   * holding it without identifying it to anybody else.
   */
  async check(council: string, user: string | null, dto: {
    customerId: string;
    documentKind: string;
    documentNumber?: string;
    givenName?: string;
    familyName?: string;
    dateOfBirth?: string;
    /** Only sent for an address check, and only ever one of the council's own
     *  properties: the applicant does not type an address, they name the
     *  property they are applying for. */
    propertyId?: string | null;
    verificationId?: string | null;
  }) {
    const cfg = await this.registry.resolve(council);
    if (!cfg.isActive || !cfg.checksIdentity) {
      throw new ConflictException('This council does not check identity electronically.');
    }
    const kind = String(dto.documentKind || '').trim();
    if (!kind) throw new BadRequestException('Say which document you are using.');
    const kinds = this.documentKinds(cfg);
    if (!kinds.some((k) => k.code === kind)) {
      throw new BadRequestException(`This council's identity provider cannot check a ${kind.replace(/_/g, ' ')}.`);
    }

    /* The address half is only ever asked about one of the COUNCIL'S OWN
       properties, named by id. The applicant never types an address, so there
       is no free-text address to store, to get wrong, or to use to go fishing
       for whether somebody is enrolled at an address the asker chose. */
    let property: any = null;
    if (dto.propertyId) {
      [property] = await this.tenant.query<any>(council,
        `SELECT id, formatted_address AS address FROM property.property WHERE id = $1`, [dto.propertyId]);
      if (!property) throw new BadRequestException('That property is not in the council\'s register.');
    }
    const wantAddress = !!property && cfg.checksAddress;

    const last4 = String(dto.documentNumber || '').replace(/\s+/g, '').slice(-4) || null;

    let answer: {
      ok: boolean; nameMatched: boolean | null; dobMatched: boolean | null;
      addressMatched: boolean | null; reference: string | null; detail: string;
    };

    if (cfg.mode === 'simulator') {
      answer = await this.simulate(council, dto, property, wantAddress);
    } else {
      answer = await this.callProvider(council, cfg, dto, property, wantAddress);
    }

    const expiresAt = answer.ok
      ? new Date(Date.now() + cfg.validMonths * 30 * 86400000).toISOString()
      : null;

    const [saved] = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.parking_identity_check
           (customer_id, verification_id, provider, status, document_kind, document_last4,
            name_matched, dob_matched, address_matched, matched_property_id,
            reference, detail, checked_at, expires_at, checked_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now(),$13,$14)
         RETURNING id, status, detail, checked_at AS "checkedAt", expires_at AS "expiresAt",
                   address_matched AS "addressMatched", matched_property_id AS "matchedPropertyId"`,
        [dto.customerId, dto.verificationId || null, cfg.provider,
          answer.ok ? 'verified' : 'refused', kind, last4,
          answer.nameMatched, answer.dobMatched, answer.addressMatched,
          answer.addressMatched === true && property ? property.id : null,
          answer.reference, answer.detail, expiresAt, user]);
      return r.rows;
    });

    return {
      ...saved,
      provider: cfg.provider,
      providerName: cfg.descriptor.name,
      simulated: cfg.mode === 'simulator',
      /* WHETHER THIS SETTLED THE ADDRESS TOO. The one field the resident's
         screen branches on, computed here rather than inferred there from
         three booleans and a configuration flag. */
      provesResidency: answer.ok && answer.addressMatched === true && cfg.addressProvesResidency,
    };
  }

  /**
   * THE SIMULATOR, and why it answers the way it does.
   *
   * It compares what was typed against the name already on the customer record
   * and says so on itself. It does not approve everything: a council testing
   * the screens needs to see a refusal as well as a pass, and a simulator that
   * always says yes teaches staff that the check always says yes.
   */
  private async simulate(council: string, dto: any, property: any, wantAddress: boolean) {
    const [cust] = await this.tenant.query<any>(council,
      `SELECT full_name AS "fullName" FROM property.customer WHERE id = $1`, [dto.customerId]);
    const typed = `${dto.givenName || ''} ${dto.familyName || ''}`.trim().toLowerCase();
    const held = String(cust?.fullName || '').trim().toLowerCase();
    const nameMatched = !!typed && !!held
      && (held.includes(typed) || typed.includes(held)
        || typed.split(/\s+/).every((w: string) => held.includes(w)));
    /* The address half simulates the real thing honestly: it says the roll
       holds this address only where the COUNCIL'S OWN register already places
       this person there, which is the one fact a simulator legitimately has. */
    let addressMatched: boolean | null = null;
    if (wantAddress && property) {
      const [link] = await this.tenant.query<any>(council,
        `SELECT 1 FROM property.property_role
          WHERE property_id = $1 AND customer_id = $2 AND is_current
            AND role IN ('owner','ratepayer','tenant','occupier','resident') LIMIT 1`,
        [property.id, dto.customerId]);
      addressMatched = !!link;
    }
    return {
      ok: nameMatched,
      nameMatched,
      dobMatched: dto.dateOfBirth ? nameMatched : null,
      addressMatched,
      reference: `SIM-${Date.now().toString(36).toUpperCase()}`,
      detail: nameMatched
        ? 'SIMULATED CHECK. Nothing was sent to any provider and nothing has been proved. '
          + 'The name given matches the name on the council\'s own customer record, which is what this simulator compares. '
          + 'A permit issued on this check is a permit issued on no check.'
        : 'SIMULATED CHECK. Nothing was sent to any provider. The name given does not match the name on the council\'s own customer record.',
    };
  }

  /**
   * THE REAL CALL.
   *
   * Deliberately thin, and deliberately failing CLOSED. Every gateway service
   * provider has its own request shape, so what belongs in this product is the
   * decision — what was proved — rather than one reseller's wire format. A
   * council whose provider needs a different body supplies it here, in one
   * method, with the rest of the module untouched.
   *
   * A provider that cannot be reached is NOT a refusal: refusing somebody
   * because a third party had an outage would be the module blaming an
   * applicant for a supplier's bad afternoon. It is an error, the applicant is
   * told to use a document instead, and the council's own four tiers are all
   * still there.
   */
  private async callProvider(council: string, cfg: ResolvedIdentityProvider, dto: any, property: any, wantAddress: boolean) {
    if (!cfg.apiUrl || !cfg.secret) {
      throw new ConflictException(
        'The council\'s identity provider is not fully configured, so the check could not be made. Use a document instead, or ask the council.');
    }
    try {
      const res = await fetch(cfg.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.secret}`,
        },
        body: JSON.stringify({
          username: cfg.username,
          documentKind: dto.documentKind,
          documentNumber: dto.documentNumber,
          givenName: dto.givenName,
          familyName: dto.familyName,
          dateOfBirth: dto.dateOfBirth,
          /* THE ADDRESS IS SENT AS THE COUNCIL HOLDS IT, not as the applicant
             typed it, because the question being asked is "does the register
             place this person at THIS property" and the property is the
             council's own record. */
          address: wantAddress && property ? property.address : undefined,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`the provider answered ${res.status}`);
      const body: any = await res.json();
      const nameMatched = body?.nameMatched === true || body?.match === true;
      const addressMatched = wantAddress ? (body?.addressMatched === true) : null;
      return {
        ok: nameMatched,
        nameMatched,
        dobMatched: body?.dobMatched ?? null,
        addressMatched,
        reference: body?.reference ? String(body.reference).slice(0, 100) : null,
        detail: nameMatched
          ? `${cfg.descriptor.name} confirmed the applicant against ${cfg.descriptor.source}.`
            + (addressMatched === true ? ' The address was confirmed as well.' : addressMatched === false ? ' The address was NOT confirmed.' : '')
          : `${cfg.descriptor.name} could not confirm the applicant against ${cfg.descriptor.source}.`,
      };
    } catch (e: any) {
      /* Logged with the council and the provider, and WITHOUT anything the
         applicant typed: a failed identity check must not put somebody's
         licence number in a log file. */
      this.log.error(`${council}: identity check through ${cfg.provider} failed: ${e?.message || e}`);
      throw new ConflictException(
        'The identity check could not be completed, because the council\'s provider did not answer. This is not a refusal and it is nothing you did. '
        + 'Try again shortly, or send the council a document instead.');
    }
  }

  /** The checks against one customer, for the officer's screen. */
  history(council: string, customerId: string) {
    return this.tenant.query(council,
      `SELECT ic.id, ic.provider, ic.status, ic.document_kind AS "documentKind",
              ic.document_last4 AS "documentLast4", ic.name_matched AS "nameMatched",
              ic.address_matched AS "addressMatched", ic.reference, ic.detail,
              ic.checked_at AS "checkedAt", ic.expires_at AS "expiresAt",
              u.display_name AS "checkedBy"
         FROM property.parking_identity_check ic
         LEFT JOIN platform.app_user u ON u.id = ic.checked_by
        WHERE ic.customer_id = $1
        ORDER BY ic.checked_at DESC NULLS LAST
        LIMIT 50`, [customerId]);
  }

  private longDate(d: any): string {
    if (!d) return '';
    const dt = new Date(typeof d === 'string' && d.length === 10 ? `${d}T00:00:00Z` : d);
    if (Number.isNaN(dt.getTime())) return String(d);
    return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
  }
}

export { PENDING_MINUTES };
