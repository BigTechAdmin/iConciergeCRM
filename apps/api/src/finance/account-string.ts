/* =============================================================================
 * THE FOUR-PART ACCOUNT NUMBER (build 50, Changes v13; migration 0511)
 *
 *   Cost Centre - Natural Account - Project - Sub Project
 *   9999        - 9999            - 9999    - 9999
 *
 * The first two parts are required. A Project or Sub Project left out is
 * 0000, which means "none". Written with dashes, spaces or nothing between
 * the parts; read back always with dashes.
 * ========================================================================== */
export const NONE = '0000';
export interface AccountParts { costCentre: string; account: string; project: string; subProject: string }

const four = (s: string) => /^[0-9]{1,4}$/.test(s) ? s.padStart(4, '0') : null;

/** The parts of an account number, or a plain-English reason it is not one. */
export function parseAccountString(input: any): AccountParts {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Give the account number: cost centre and natural account at least, for example 1100-5400.');
  let parts = raw.split(/[\s\-./]+/).filter(Boolean);
  if (parts.length === 1 && /^[0-9]{8}([0-9]{4}){0,2}$/.test(parts[0])) parts = parts[0].match(/.{4}/g) as string[];
  if (parts.length < 2) throw new Error(`"${raw}" has only one part. An account number is Cost Centre-Natural Account-Project-Sub Project, for example 1100-5400-0000-0000.`);
  if (parts.length > 4) throw new Error(`"${raw}" has more than four parts. An account number is Cost Centre-Natural Account-Project-Sub Project.`);
  const names = ['cost centre', 'natural account', 'project', 'sub project'];
  const out = parts.map((p, i) => { const f = four(p); if (!f) throw new Error(`The ${names[i]} in "${raw}" is "${p}". Each part is up to four digits.`); return f; });
  while (out.length < 4) out.push(NONE);
  if (out[0] === NONE) throw new Error('The cost centre is required; 0000 is not a cost centre.');
  if (out[1] === NONE) throw new Error('The natural account is required; 0000 is not an account.');
  if (out[2] === NONE && out[3] !== NONE) throw new Error('A sub project belongs to a project: give the project as well.');
  return { costCentre: out[0], account: out[1], project: out[2], subProject: out[3] };
}

export function formatAccount(p: Partial<AccountParts>): string {
  return [p.costCentre, p.account, p.project, p.subProject].map((x) => (x && String(x).trim()) || NONE).join('-');
}

/** The ids behind an account number, or a reason one part is unknown. */
export async function resolveAccountString(c: { query: (sql: string, p?: any[]) => Promise<any> }, input: any) {
  const p = parseAccountString(input);
  const cc = (await c.query(`SELECT id, is_active FROM property.gl_cost_centre WHERE code=$1`, [p.costCentre])).rows[0];
  if (!cc) throw new Error(`There is no cost centre ${p.costCentre}.`);
  const acct = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [p.account])).rows[0];
  if (!acct) throw new Error(`There is no natural account ${p.account}.`);
  let projectId: string | null = null, subProjectId: string | null = null;
  if (p.project !== NONE) {
    const pr = (await c.query(`SELECT id, is_active FROM property.gl_project WHERE code=$1`, [p.project])).rows[0];
    if (!pr) throw new Error(`There is no project ${p.project}.`);
    if (!pr.is_active) throw new Error(`Project ${p.project} is closed to new costs.`);
    projectId = pr.id;
    if (p.subProject !== NONE) {
      const sp = (await c.query(`SELECT id, is_active FROM property.gl_sub_project WHERE project_id=$1 AND code=$2`, [pr.id, p.subProject])).rows[0];
      if (!sp) throw new Error(`Project ${p.project} has no sub project ${p.subProject}.`);
      if (!sp.is_active) throw new Error(`Sub project ${p.project}-${p.subProject} is closed to new costs.`);
      subProjectId = sp.id;
    }
  }
  return { parts: p, text: formatAccount(p), costCentreId: cc.id as string, accountId: acct.id as string, projectId, subProjectId };
}
