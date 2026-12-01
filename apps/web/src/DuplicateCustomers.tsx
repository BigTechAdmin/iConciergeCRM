import { useEffect, useState } from 'react';
import { api } from './api';
import { Drawer } from './Drawer';
import { fmtDate } from './ui';

/* =============================================================================
 * POSSIBLE DUPLICATE CUSTOMERS (14 November, Changes for Claude v4).
 *
 * The report of groups of customer records that look like one person or
 * organisation, with the reasons each group was found and how alike its
 * records are. For each group the officer:
 *
 *   - chooses the record to KEEP (the radio; the record with the most attached
 *     to it is suggested, nothing more);
 *   - ticks the records to merge INTO it (all of them by default; untick one to
 *     leave it out of this merge);
 *   - ticks the group itself to include it in the merge, or presses "Not the
 *     same customer" so the group is never reported again.
 *
 * "Select all" and "Clear all" work across every group shown. Merge moves every
 * related record (properties, requests, bookings, payments, communications,
 * everything that refers to a customer) to the record being kept, through the
 * same merge the Merge Customers screen uses, and the screen reports group by
 * group which merged and which could not, and why.
 * ===========================================================================*/
type Cust = { id: string; customerNumber: string | null; name: string; kind: string; email: string | null; mobile: string | null; address: string | null; properties: number; requests: number; createdAt: string };
type Group = { key: string; score: number; level: string; reasons: string[]; suggestedKeepId: string | null; customers: Cust[] };
type Choice = { on: boolean; keep: string; merge: Record<string, boolean> };

export function DuplicateCustomers({ canMerge, onClose, onBack, onOpenCustomer, onDone }: {
  canMerge: boolean; onClose: () => void; onBack?: () => void; onOpenCustomer?: (id: string) => void; onDone: (msg: string) => void;
}) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [total, setTotal] = useState(0);
  const [minScore, setMinScore] = useState(0);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const load = () => {
    setGroups(null); setErr(null);
    api.duplicateCustomers(minScore).then((r: any) => {
      const gs: Group[] = r.groups || [];
      setGroups(gs); setTotal(r.total || gs.length);
      const ch: Record<string, Choice> = {};
      for (const g of gs) {
        const keep = g.suggestedKeepId || g.customers[0]?.id;
        ch[g.key] = { on: false, keep, merge: Object.fromEntries(g.customers.filter((c) => c.id !== keep).map((c) => [c.id, true])) };
      }
      setChoice(ch);
    }).catch((e: any) => { setErr(String(e?.message || e)); setGroups([]); });
  };
  useEffect(load, [minScore]); // eslint-disable-line react-hooks/exhaustive-deps

  const setKeep = (g: Group, id: string) => setChoice((c) => ({ ...c, [g.key]: { ...c[g.key], keep: id, merge: Object.fromEntries(g.customers.filter((x) => x.id !== id).map((x) => [x.id, c[g.key]?.merge?.[x.id] ?? true])) } }));
  const setMerge = (g: Group, id: string, v: boolean) => setChoice((c) => ({ ...c, [g.key]: { ...c[g.key], merge: { ...c[g.key].merge, [id]: v } } }));
  const setOn = (g: Group, v: boolean) => setChoice((c) => ({ ...c, [g.key]: { ...c[g.key], on: v } }));
  const all = (v: boolean) => setChoice((c) => Object.fromEntries(Object.entries(c).map(([k, x]) => [k, { ...x, on: v }])));

  const chosen = (groups || []).filter((g) => choice[g.key]?.on).map((g) => {
    const ch = choice[g.key];
    return { survivorId: ch.keep, sourceIds: Object.entries(ch.merge).filter(([id, v]) => v && id !== ch.keep).map(([id]) => id) };
  }).filter((g) => g.sourceIds.length);
  const records = chosen.reduce((t, g) => t + g.sourceIds.length, 0);

  async function merge() {
    setBusy(true); setErr(null); setNote(null);
    try {
      const r: any = await api.mergeDuplicateGroups(chosen);
      const failed = (r.results || []).filter((x: any) => !x.ok);
      setConfirming(false);
      if (failed.length) setErr(`${r.mergedGroups} group(s) merged. ${failed.length} could not be: ${failed.map((f: any) => f.error).join(' ')}`);
      else onDone(`${r.mergedRecords} duplicate record${r.mergedRecords === 1 ? '' : 's'} merged into ${r.mergedGroups} customer${r.mergedGroups === 1 ? '' : 's'}. Every related record moved with them.`);
      load();
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  }
  async function notSame(g: Group) {
    setBusy(true); setErr(null);
    try { await api.markNotDuplicates(g.customers.map((c) => c.id)); setNote(`Recorded: ${g.customers.map((c) => c.name).join(' and ')} are not the same customer, so they will not be reported again.`); load(); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  }

  return (
    <Drawer title="Possible Duplicate Customers" width={1100} initialFull onClose={onClose} onBack={onBack}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canMerge && !confirming && <button className="lg-btn" disabled={busy} onClick={() => (chosen.length ? setConfirming(true) : setErr('Tick Merge this group on at least one group (or press Select all groups), then press Merge.'))}>Merge the ticked groups ({chosen.length})</button>}
        {canMerge && confirming && <>
          <span className="lg-fs-md lg-text-danger">Merge {records} record{records === 1 ? '' : 's'} into {chosen.length} customer{chosen.length === 1 ? '' : 's'}? This cannot be undone.</span>
          <button className="lg-btn--ghost" onClick={() => setConfirming(false)}>Go back</button>
          <button className="lg-btn" disabled={busy} onClick={merge}>{busy ? 'Merging…' : 'Yes, merge them'}</button>
        </>}
      </>}>
      <p className="lg-fs-md lg-mt-0">Customer records that share an email address, a mobile number or a business name, or the same name on the same property. For each group choose the record to <b>keep</b> and tick the records to merge into it. Everything attached to a merged record (properties, requests, bookings, payments and communications) moves to the record you keep.</p>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-3">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Show
          <select className="lg-input lg-m-0" value={minScore} onChange={(e) => setMinScore(Number(e.target.value))}>
            <option value={0}>every possible duplicate</option>
            <option value={35}>medium and high likelihood</option>
            <option value={60}>high likelihood only</option>
          </select>
        </label>
        {canMerge && <><button type="button" className="lg-btn--ghost" onClick={() => all(true)} disabled={!groups?.length}>Select all groups</button>
          <button type="button" className="lg-btn--ghost" onClick={() => all(false)} disabled={!groups?.length}>Clear all</button></>}
        <span className="lg-fs-md lg-text-muted" role="status">{groups === null ? 'Looking for duplicates…' : `${total} group${total === 1 ? '' : 's'} found${total > (groups?.length || 0) ? `, the first ${groups?.length} shown` : ''}.`}</span>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {note && <div className="lg-banner lg-mb-3" role="status">{note}</div>}
      {groups && groups.length === 0 && !err && <div className="lg-text-muted">No possible duplicates found.</div>}
      {(groups || []).map((g) => {
        const ch = choice[g.key]; if (!ch) return null;
        return (
          <div key={g.key} className="lg-dup-group">
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-2">
              {canMerge && <label className="lg-flex lg-gap-2 lg-items-center lg-fw-700"><input type="checkbox" checked={ch.on} onChange={(e) => setOn(g, e.target.checked)} /> Merge this group</label>}
              <span className={`lg-dup-level lg-dup-level--${g.level.toLowerCase()}`}>{g.level} likelihood ({g.score})</span>
              <span className="lg-fs-md">{g.reasons.join(' · ')}</span>
              <span className="lg-flex-1" />
              {canMerge && <button type="button" className="lg-btn--ghost lg-btn--sm" disabled={busy} onClick={() => notSame(g)}>Not the same customer</button>}
            </div>
            <table className="lg-table lg-table--plain">
              <thead><tr><th>Keep</th><th>Merge in</th><th>Customer</th><th>Email</th><th>Mobile</th><th>Address</th><th className="lg-text-right">Properties</th><th className="lg-text-right">Requests</th><th>Created</th></tr></thead>
              <tbody>
                {g.customers.map((c) => (
                  <tr key={c.id}>
                    <td><input type="radio" name={`keep-${g.key}`} aria-label={`Keep ${c.name}`} checked={ch.keep === c.id} onChange={() => setKeep(g, c.id)} disabled={!canMerge} /></td>
                    <td>{ch.keep === c.id ? <span className="lg-fs-sm lg-text-muted">kept</span>
                      : <input type="checkbox" aria-label={`Merge ${c.name} into the record kept`} checked={!!ch.merge[c.id]} onChange={(e) => setMerge(g, c.id, e.target.checked)} disabled={!canMerge} />}</td>
                    <td>{onOpenCustomer ? <button type="button" className="lg-linklike" onClick={() => onOpenCustomer(c.id)}>{c.name}</button> : c.name} <span className="lg-fs-sm lg-text-muted">{c.customerNumber || ''}</span></td>
                    <td>{c.email || ''}</td><td>{c.mobile || ''}</td><td>{c.address || ''}</td>
                    <td className="lg-text-right">{c.properties}</td><td className="lg-text-right">{c.requests}</td><td>{fmtDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </Drawer>
  );
}
