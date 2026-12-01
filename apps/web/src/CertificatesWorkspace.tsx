import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { CertificatesPanel } from './CertificatesPanel';
import { FloatList } from './FloatList';
import { CertificateOrders } from './PropertyInfo';

/* =============================================================================
 * CERTIFICATES, A MENU HEADING OF THEIR OWN (11 November, Changes for Claude
 * v1: "Certificates should have a separate main heading and include all kinds
 * of certificates as Section 10.7, 603, 721 etc").
 *
 * Issuing a certificate used to be possible only from inside a property. This
 * screen is the front door: find the property, then issue any certificate type
 * the council offers (10.7 planning, 603 rates, 735A, 121ZP, drainage diagram
 * and the rest), and a register of every certificate issued, filterable by
 * type. The issuing itself is the same panel the property drawer uses, so the
 * fee, the snapshot and the receipt work exactly as they always have.
 * ===========================================================================*/
export const CERTIFICATE_TABS: Array<{ key: string; label: string }> = [
  { key: 'issue', label: 'Issue a Certificate' },
  { key: 'register', label: 'Certificate Register' },
  { key: 'orders', label: 'Certificate Orders' },
];

export function CertificatesWorkspace({ tab = 'issue', onOpenProperty, canEdit = false, canConfig = false }: { tab?: string; onOpenProperty?: (id: string) => void; canEdit?: boolean; canConfig?: boolean }) {
  const label = CERTIFICATE_TABS.find((t) => t.key === tab)?.label || 'Certificates';
  return (
    <div>
      <ScreenTitleBar {...moduleHeader('Certificates', label)} />
      <div className="lg-certificates__body">
        {tab === 'register' ? <Register onOpenProperty={onOpenProperty} canEdit={canEdit} /> : tab === 'orders' ? <CertificateOrders canEdit={canEdit} canConfig={canConfig} /> : <Issue />}
      </div>
    </div>
  );
}

function Issue() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Array<{ id: string; propertyNumber: string; address: string }>>([]);
  const [chosen, setChosen] = useState<{ id: string; address: string } | null>(null);
  useEffect(() => {
    if (chosen || q.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => { api.searchPropertiesTool(q.trim()).then(setHits).catch(() => setHits([])); }, 250);
    return () => clearTimeout(t);
  }, [q, chosen]);
  return (
    <div>
      <p className="lg-fs-md lg-text-muted lg-mb-3">Find the property, then choose the certificate type. The fee comes from the adopted fees and charges, and the certificate records the property as it stands today.</p>
      <label className="lg-label" htmlFor="lg-cert-prop">Property</label>
      <div className="lg-certificates__search">
        <input id="lg-cert-prop" className="lg-input" value={chosen ? chosen.address : q} placeholder="Search by address or property number"
          onChange={(e) => { setChosen(null); setQ(e.target.value); }} autoComplete="off" />
        {!chosen && hits.length > 0 && (
          <FloatList className="lg-certificates__hits">
            {hits.map((h) => (
              <button key={h.id} type="button" className="lg-certificates__hit" onClick={() => { setChosen({ id: h.id, address: h.address }); setHits([]); }}>
                <span className="lg-fw-600">{h.address}</span> <span className="lg-text-muted lg-fs-sm">{h.propertyNumber}</span>
              </button>
            ))}
          </FloatList>
        )}
      </div>
      {chosen ? <div className="lg-mt-3"><CertificatesPanel key={chosen.id} propertyId={chosen.id} /></div>
        : <p className="lg-fs-sm lg-text-muted lg-mt-3">No property chosen yet.</p>}
    </div>
  );
}

function Register({ onOpenProperty, canEdit }: { onOpenProperty?: (id: string) => void; canEdit?: boolean }) {
  /* Changes for Claude version 8: every search screen can create a new record. Issuing opens
     where every new record opens, and the register is read again when it closes. */
  const [issuing, setIssuing] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<Array<{ code: string; label: string }>>([]);
  const [type, setType] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.certificateTypes().then(setTypes).catch(() => setTypes([])); }, []);
  const [reload, setReload] = useState(0);
  useEffect(() => { api.certificateRegister({ type }).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setRows([]); setErr(String(e?.message || e)); }); }, [type, reload]);
  const cols: GridCol[] = [
    { key: 'certificateNumber', label: 'Certificate reference' },
    { key: 'typeLabel', label: 'Type' },
    { key: 'address', label: 'Property' },
    { key: 'applicantName', label: 'Applicant' },
    { key: 'applicantReference', label: 'Reference', defaultHidden: true },
    { key: 'fee', label: 'Fee', align: 'right', render: (r) => fmtMoney(r.fee) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'cancelled' ? 'Cancelled' : 'Issued'} tone={r.status === 'cancelled' ? 'neutral' : 'good'} /> },
    { key: 'issuedAt', label: 'Issued', render: (r) => fmtDate(r.issuedAt) },
  ];
  return (
    <>
    {issuing && <Drawer title="New certificate" onClose={() => { setIssuing(false); setReload((n) => n + 1); }}><Issue /></Drawer>}
    <DataGrid gridId="certificate-register" columns={cols} rows={rows} error={err}
      createLabel={canEdit ? 'Issue a Certificate' : undefined} onCreate={canEdit ? () => setIssuing(true) : undefined}
      onRowClick={(r) => { if (r.propertyId && onOpenProperty) onOpenProperty(r.propertyId); }}
      toolbarExtra={
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">Type
          <select className="lg-input lg-m-0 lg-certificates__type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All certificate types</option>
            {types.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
          </select>
        </label>}
      empty={emptyState('No certificates issued yet.', 'Certificates issued from a property, or from "Issue a Certificate", are listed here.')} />
    </>
  );
}
