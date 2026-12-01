import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { SECRET } from '../identity/secret-store';

/* =============================================================================
 * WHO CAN PROVE SOMEBODY IS WHO THEY SAY THEY ARE.
 *
 * =============================================================================
 * THE DISTINCTION THIS WHOLE FILE TURNS ON
 * =============================================================================
 * An identity check and an address check are different things, and one word
 * keeps collapsing them:
 *
 *   IDENTITY  is this really Jane Smith, born on that date?
 *   ADDRESS   does Jane Smith live at 47 Kentucky Street?
 *
 * Verifying a driver licence against Transport for NSW proves the first and
 * says nothing about the second. A council that treated a verified licence as
 * proof of residency would be issuing resident parking permits to anybody who
 * holds a licence, which is everybody.
 *
 * So every descriptor below declares what it can prove, SEPARATELY, and the
 * module only ever uses what a provider claims. The one that can prove both is
 * the electoral-roll check, and the reason is worth stating: the Australian
 * Electoral Commission holds a person's enrolled residential address, enrolment
 * is compulsory, and the Document Verification Service's own checkable list
 * includes address details from the AEC. A tenant enrolled at the property can
 * have their address confirmed in seconds, with no document and no officer —
 * which is the gap in this module, because a tenant is not in the rates record.
 *
 * =============================================================================
 * WHY THIS IS A REGISTRY AND NOT AN INTEGRATION WITH ONE COMPANY
 * =============================================================================
 * A council cannot connect to the DVS directly. Becoming a gateway service
 * provider costs AUD $25,000 to apply and another $25,000 on production access,
 * plus a per-query charge, so every council in the country reaches it through a
 * reseller — and which reseller is a commercial decision the council has
 * already made, usually as part of something else entirely. Hard-coding one
 * vendor's API into a local government ERP would be telling two hundred
 * councils which supplier to use.
 *
 * So this is shaped exactly like the payment gateway registry beside it: a
 * catalogue of what is possible, a council's own credentials, and a SIMULATOR
 * as the default so that a fresh install never calls anybody at all.
 *
 * =============================================================================
 * AND WHAT A COUNCIL IS TOLD IT COSTS
 * =============================================================================
 * Each descriptor carries the shape of its pricing rather than a dollar figure.
 * A number hard-coded here would be a lie within a year, and the one thing
 * worse than not quoting a price is quoting last year's.
 * ===========================================================================*/

export type IdentityCapability = 'identity' | 'address';

export type IdentityCredential = {
  key: string;
  label: string;
  hint?: string;
  secret?: boolean;
  required?: boolean;
};

export type IdentityDescriptor = {
  code: string;
  name: string;
  /** Who actually answers the question, in a sentence a council recognises.
   *  Written for the STAFF catalogue, where it sits in a column of its own. */
  source: string;
  /** The same answer in two or three words, for a sentence a RESIDENT reads.
   *  The long form was being dropped straight into "used to ask … the
   *  question", which came out as a paragraph in the middle of a sentence. */
  askedOf: string;
  /** What this provider is CAPABLE of. What a council has actually bought is
   *  on its own configuration row, because a reseller sells the document checks
   *  and the electoral-roll check separately. */
  capable: IdentityCapability[];
  /** Whether an address answer from this provider is strong enough to issue a
   *  permit on without an officer reading anything. */
  addressIsResidency: boolean;
  /** What it costs, in shape rather than in dollars. */
  cost: string;
  /** What it does NOT prove. Written out, because every one of these has a
   *  limit and the limit is what a council gets wrong. */
  limits: string;
  credentials: IdentityCredential[];
  defaultApiUrl?: string;
  /** Whether choosing it commits the council to anything beyond money. */
  commitment?: string;
};

export const IDENTITY_CATALOGUE: IdentityDescriptor[] = [
  {
    code: 'SIMULATOR',
    name: 'Simulator',
    source: 'This system, from the council\'s own customer record',
    askedOf: 'this council\'s own records',
    capable: ['identity'],
    addressIsResidency: false,
    cost: 'Nothing. No provider is contacted.',
    limits:
      'It proves NOTHING about the applicant. It answers from the name already on the customer record so that a council can see the screens, test the flow and train staff without an identity contract. '
      + 'A permit issued on a simulated check is a permit issued on no check, and every answer it gives says so on itself.',
    credentials: [],
  },
  {
    code: 'DVS_GATEWAY',
    name: 'Document Verification Service, through your gateway provider',
    source: 'The issuing authority\'s own record: Transport for NSW, DFAT, Services Australia, the Registry of Births Deaths and Marriages, and the Australian Electoral Commission',
    askedOf: 'the authority that issued your document',
    /* THE ONE THAT CAN DO BOTH, and the reason this module has an identity
       feature at all. The AEC holds the enrolled residential address and
       enrolment is compulsory, so for a tenant this is stronger evidence than
       the utility bill a council would otherwise ask an officer to read. */
    capable: ['identity', 'address'],
    addressIsResidency: true,
    cost:
      'Per check, through whichever gateway service provider the council already uses. The Attorney-General\'s Department charges the GATEWAY $0.70 a query and resellers add their own margin; '
      + 'connecting directly is not an option for a council, because that costs $25,000 to apply and $25,000 more on production access.',
    limits:
      'It compares what the applicant typed against the issuing authority\'s record and answers match or no match. It does not return the person\'s details, so this system never receives a date of birth or a document number it did not already have. '
      + 'The ADDRESS half is a separate product from the document half: a council that has bought only document checks must leave "this provider can check an address" switched off, or the module will believe it can prove something it cannot.',
    credentials: [
      { key: 'username', label: 'Gateway username', required: true, hint: 'Issued by your gateway service provider, not by the Attorney-General\'s Department.' },
      { key: 'secret', label: 'Gateway secret', secret: true, required: true, hint: 'Stored encrypted with a key held outside the database, and never shown again.' },
      { key: 'apiUrl', label: 'Gateway address', required: true, hint: 'Your provider\'s endpoint. There is no single national address: every reseller has its own.' },
    ],
    commitment:
      'Using the DVS binds the council to the Identity Verification Services terms and a data sharing agreement, and the Attorney-General\'s Department has to approve the council\'s use as reasonable, necessary and proportionate. Arrange that before switching this to live.',
  },
  {
    code: 'DOCUMENT_SELFIE',
    name: 'Document and selfie check',
    source: 'A commercial provider that reads the document and matches it to a photograph of the applicant',
    askedOf: 'the council\'s checking provider',
    capable: ['identity'],
    /* IT CANNOT PROVE RESIDENCY and must not be configured as though it could.
       The address printed on a licence is what the holder last told the
       registry, which is not the same as where they live now, and a provider
       that reads it off the card is reading the card rather than the register. */
    addressIsResidency: false,
    cost: 'Per verification, with no subscription and no contract at the smaller providers. The right answer for a council with no existing identity arrangement.',
    limits:
      'It proves the applicant is the person on the document. It does NOT prove where they live: the address printed on a licence is what the holder last told the registry, and reading it off the card is reading the card rather than the register. '
      + 'Use it to establish identity, then prove the address from the council\'s own records, a document an officer reads, or a code posted to the property.',
    credentials: [
      { key: 'username', label: 'Account or publishable key', required: true },
      { key: 'secret', label: 'Secret key', secret: true, required: true, hint: 'Stored encrypted and never shown again.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use the provider\'s own address.' },
    ],
  },
  {
    code: 'COUNTER',
    name: 'An officer sighted the documents',
    source: 'A person at the counter, looking at the originals',
    askedOf: 'an officer at the counter',
    capable: ['identity'],
    addressIsResidency: false,
    cost: 'Nothing beyond the officer\'s time.',
    limits:
      'The oldest check there is and still a real one: an officer looked at the original document. It is recorded with the officer\'s name, which is the whole point — it is evidence of what a NAMED PERSON did, and that is what an auditor reads. '
      + 'It cannot be done from the app, so it is the counter\'s answer rather than the resident\'s.',
    credentials: [],
  },
];

const BY_CODE = new Map(IDENTITY_CATALOGUE.map((d) => [d.code, d]));
export function describeIdentityProvider(code: string): IdentityDescriptor | null {
  return BY_CODE.get(String(code || '').toUpperCase()) || null;
}

export type ResolvedIdentityProvider = {
  provider: string;
  descriptor: IdentityDescriptor;
  mode: 'simulator' | 'live';
  apiUrl: string | null;
  username: string | null;
  secret: string | null;
  checksIdentity: boolean;
  checksAddress: boolean;
  addressProvesResidency: boolean;
  validMonths: number;
  isActive: boolean;
};

@Injectable()
export class IdentityRegistry {
  private readonly log = new Logger(IdentityRegistry.name);
  constructor(private readonly tenant: TenantService) {}

  catalogue(): IdentityDescriptor[] { return IDENTITY_CATALOGUE; }

  /**
   * What the SETTINGS SCREEN is shown. Deliberately a different query from
   * `resolve` below, and deliberately one that does not select the secret
   * column at all.
   *
   * A single function serving both would eventually return the credential to
   * the settings screen, and nobody would notice until it was sitting in
   * somebody's browser. The payment gateway registry beside this one is split
   * the same way for the same reason, and the note there is worth reading.
   */
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT provider, mode, api_url AS "apiUrl", api_username AS "username",
              api_secret IS NOT NULL AND api_secret <> '' AS "hasSecret",
              checks_identity AS "checksIdentity", checks_address AS "checksAddress",
              address_proves_residency AS "addressProvesResidency",
              valid_months AS "validMonths", is_active AS "isActive", notes
         FROM property.parking_identity_config WHERE id = 1`);
    const d = describeIdentityProvider(row?.provider || 'SIMULATOR');
    return {
      ...(row || { provider: 'SIMULATOR', mode: 'simulator', isActive: false }),
      descriptor: d,
      catalogue: IDENTITY_CATALOGUE,
    };
  }

  async save(council: string, user: string | null, dto: any) {
    const code = String(dto?.provider || 'SIMULATOR').toUpperCase();
    const d = describeIdentityProvider(code);
    if (!d) throw new BadRequestException(`"${code}" is not an identity provider this product knows about.`);
    const mode = dto?.mode === 'live' ? 'live' : 'simulator';

    /* ---- THE TWO REFUSALS THAT STOP A COUNCIL BELIEVING SOMETHING FALSE ---
       Both are about the same mistake seen from two sides: configuring a
       capability the provider does not have. The database refuses the second
       of them too, because it decides whether somebody gets a permit without
       an officer reading anything. */
    const checksAddress = dto?.checksAddress === true;
    if (checksAddress && !d.capable.includes('address')) {
      throw new BadRequestException(
        `${d.name} cannot check an address. ${d.limits.split('.')[0]}.`);
    }
    const addressProves = dto?.addressProvesResidency === true;
    if (addressProves && !d.addressIsResidency) {
      throw new BadRequestException(
        `An address answer from ${d.name} is not proof that somebody lives at a property, so it cannot be set to issue a permit on its own. ${d.limits}`);
    }
    if (mode === 'live' && d.credentials.some((c) => c.required) && !dto?.secret && !dto?.keepSecret) {
      throw new BadRequestException(
        `${d.name} needs its credentials before it can be switched to live. Enter them, run a test check, and then switch it over.`);
    }

    return this.tenant.withUser(council, user, async (c) => {
      /* The secret is sealed by the same vault that holds the payment
         credential and the mail password. Only written when one was supplied,
         so saving the screen without retyping it keeps what is stored. */
      let sealed: string | null | undefined;
      if (dto?.secret) {
        sealed = await secrets.seal(this.tenant, council, SECRET.parkingIdentitySecret(council), String(dto.secret));
      }
      await c.query(
        `UPDATE property.parking_identity_config
            SET provider = $1, mode = $2, api_url = $3, api_username = $4,
                api_secret = COALESCE($5, api_secret),
                checks_identity = $6, checks_address = $7, address_proves_residency = $8,
                valid_months = $9, is_active = $10, notes = $11, updated_at = now()
          WHERE id = 1`,
        [code, mode, this.trim(dto?.apiUrl), this.trim(dto?.username), sealed ?? null,
          dto?.checksIdentity !== false, checksAddress, addressProves,
          Number(dto?.validMonths) || 24, dto?.isActive === true, this.trim(dto?.notes)]);
      return { saved: true, provider: code, mode };
    });
  }

  /**
   * The council's arrangement, with the credential, read at the moment it is
   * needed and never handed to a screen.
   */
  async resolve(council: string): Promise<ResolvedIdentityProvider> {
    const [row] = await this.tenant.query<any>(council,
      `SELECT provider, mode, api_url AS "apiUrl", api_username AS "username", api_secret AS "storedSecret",
              checks_identity AS "checksIdentity", checks_address AS "checksAddress",
              address_proves_residency AS "addressProvesResidency",
              valid_months AS "validMonths", is_active AS "isActive"
         FROM property.parking_identity_config WHERE id = 1`);
    const code = String(row?.provider || 'SIMULATOR').toUpperCase();
    const descriptor = describeIdentityProvider(code) || IDENTITY_CATALOGUE[0];
    let secret: string | null = null;
    if (row?.storedSecret) {
      secret = await secrets.readOrNull(this.tenant, council, SECRET.parkingIdentitySecret(council), row.storedSecret);
      if (!secret) {
        this.log.error(
          `${council}: the identity provider credential could not be decrypted. `
          + 'Re-enter it under Parking, Identity checks. Identity verification will fall back to asking for documents until then.');
      }
    }
    return {
      provider: code,
      descriptor,
      mode: row?.mode === 'live' ? 'live' : 'simulator',
      apiUrl: row?.apiUrl || descriptor.defaultApiUrl || null,
      username: row?.username || null,
      secret,
      /* A capability the PROVIDER does not have is off whatever the row says.
         The row is the council's purchase; the descriptor is the truth. */
      checksIdentity: row?.checksIdentity !== false && descriptor.capable.includes('identity'),
      checksAddress: row?.checksAddress === true && descriptor.capable.includes('address'),
      addressProvesResidency: row?.addressProvesResidency === true && descriptor.addressIsResidency,
      validMonths: Number(row?.validMonths) || 24,
      isActive: row?.isActive === true,
    };
  }

  private trim(v: any): string | null {
    const s = v == null ? '' : String(v).trim();
    return s ? s : null;
  }
}
