import { useEffect, useState } from 'react';
import { cmLive } from './api';
import { fmtDate, fmtDateTime } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * RELATED DOCUMENTS IN CONTENT MANAGER (CRM-11).
 *
 * On a customer, a property, a service request and a complaint: the documents
 * iConciergeCRM has registered in the council's Content Manager for it, with
 * their record numbers, and a live search of its Content Manager container.
 * Only records whose security level the officer is cleared for are listed, and
 * the screen says how many it left out rather than pretending they are not
 * there. A record opens through iConciergeCRM, which checks again, or in
 * Content Manager's own web client where the council has set its address.
 *
 * Draws nothing at all where the connector is off and nothing has been sent.
 * ===========================================================================*/
export function ContentManagerDocuments({ kind, id }: { kind: 'customer' | 'property' | 'service_request' | 'complaint'; id: string }) {
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (term?: string) => {
    setBusy(true); setErr(null);
    cmLive.related(kind, id, term).then(setD).catch((e: any) => setErr(e?.message || String(e))).finally(() => setBusy(false));
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [kind, id]);
  if (!d && !err) return null;
  if (d && !d.enabled && !(d.captured || []).length) return null;
  if (err && /permission|need /i.test(err)) return null;

  const open = async (uri: string, name: string) => {
    try { await cmLive.open(kind, uri, name); } catch (e: any) { setErr(e?.message || String(e)); }
  };
  return (
    <section aria-label="Related documents in Content Manager" className="lg-mt-5">
      <div className="lg-group-head">Related documents in Content Manager</div>
      <div className="lg-content-manager-documents__box">
        {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
        {d?.container && <div className="lg-fs-md lg-text-muted lg-mb-2">Container <b className="lg-text-brand">{d.container.recordNumber}</b>{d.container.title ? `, ${d.container.title}` : ''}</div>}
        {(d?.captured || []).length > 0 && (
          <>
            <div className="lg-fs-md lg-fw-700 lg-content-manager-documents__margin-sp-1-0-sp-2">Sent from iConciergeCRM</div>
            <table className="lg-w-full lg-collapse lg-fs-md">
              <thead><tr>{['Record number', 'Title', 'Registered'].map((h) => <th key={h} className="lg-content-manager-documents__th">{h}</th>)}</tr></thead>
              <tbody>
                {d.captured.map((c: any) => (
                  <tr key={c.recordNumber}><td className="lg-content-manager-documents__td"><b>{c.recordNumber}</b></td><td className="lg-content-manager-documents__td">{c.title}</td><td className="lg-content-manager-documents__td">{fmtDateTime(c.capturedAt)}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {d?.enabled && (
          <form onSubmit={(e) => { e.preventDefault(); load(q.trim() || undefined); }} className="lg-flex lg-gap-2 lg-wrap lg-content-manager-documents__margin-sp-3-0-sp-2">
            <input aria-label="Search Content Manager by title" placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} className="lg-input lg-flex-1 lg-content-manager-documents__input-i1" />
            <button type="submit" className="lg-btn--ghost" disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
          </form>
        )}
        {d?.problem && <div className="lg-fs-md lg-text-muted">{d.problem}</div>}
        {d?.searched && (
          (d.records || []).length === 0
            ? <div className="lg-fs-md lg-text-muted">No Content Manager records found.</div>
            : (
              <table className="lg-w-full lg-collapse lg-fs-md">
                <thead><tr>{['Record number', 'Title', 'Type', 'Registered', ''].map((h, i) => <th key={i} className="lg-content-manager-documents__th">{h}</th>)}</tr></thead>
                <tbody>
                  {d.records.map((r: any) => (
                    <tr key={r.uri}>
                      <td className="lg-content-manager-documents__td"><b>{r.number}</b></td><td className="lg-content-manager-documents__td">{r.title}</td><td className="lg-content-manager-documents__td">{r.recordType}</td>
                      <td className="lg-content-manager-documents__td">{r.dateRegistered ? fmtDate(r.dateRegistered) : ''}</td>
                      <td className="lg-nowrap lg-text-right lg-content-manager-documents__td">
                        <button className="lg-btn--ghost" onClick={() => open(r.uri, `${r.number || r.uri}${r.extension ? '.' + r.extension : ''}`)}>Open</button>
                        {r.openUrl && <a href={r.openUrl} target="_blank" rel="noopener noreferrer" className="lg-ml-2 lg-fs-md">In Content Manager</a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
        )}
        {d?.hidden > 0 && <div className="lg-fs-md lg-text-muted lg-mt-2">{d.hidden} record{d.hidden === 1 ? ' is' : 's are'} not shown because of {d.hidden === 1 ? 'its' : 'their'} security level.</div>}
      </div>
    </section>
  );
}

