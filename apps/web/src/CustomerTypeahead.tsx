import { useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api } from './api';
import { CustomerForm } from './CustomerForm';
import { useSuggestionKeys } from './a11y';
import './styles/screens/batch1.css';

export type CustomerPick = { customerId?: string; customerName?: string; label: string; email?: string; mobile?: string };

/**
 * Type-ahead that links to an existing customer (so ratepayers / property owners
 * reference real customer records — the modules stay joined up). If nobody
 * matches, "Create new customer" opens the full customer form so the record that
 * ends up linked is a legitimate, complete customer.
 */
/* `field` is how this typeahead takes part in the required-field rule stated in
   Dialog.tsx. Spread whatever `require()` returned onto it, and the id,
   aria-required and aria-invalid land on the SEARCH BOX — the control with
   somewhere to put a cursor — so a refused press can name this field and focus
   it. Nothing is spread onto the chosen-customer row: by the time that row is
   drawn the field is filled, and there is nothing to send anybody back to. */
export function CustomerTypeahead({ value, onChange, placeholder, field }: {
  value: CustomerPick | null; onChange: (v: CustomerPick | null) => void; placeholder?: string;
  field?: Record<string, unknown>;
}) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Array<{ id: string; customerNumber: string; name: string; email: string; mobile: string; address?: string }>>([]);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  /* The suggestions were a stack of `<div onMouseDown>` in a box that scrolls,
     so a keyboard user could type a name, watch the matches appear and reach
     none of them (WCAG 2.1.1). The shared hook in a11y.ts gives the list Down /
     Up / Enter / Escape and tells a screen reader which match is current. */
  const pick = (o: { id: string; name: string; email: string; mobile: string }) => {
    onChange({ customerId: o.id, label: o.name, email: o.email, mobile: o.mobile }); setOpen(false);
  };
  const keys = useSuggestionKeys(opts, open, pick, () => setOpen(false));

  function search(text: string) {
    setQ(text); clearTimeout(timer.current);
    if (text.trim().length < 1) { setOpts([]); setOpen(false); return; }
    // DELIBERATE: a debounced typeahead. A search that fails leaves the previous
    // suggestions alone and the next keystroke asks again, so nothing is
    // asserted about the customers that do or do not exist.
    timer.current = setTimeout(async () => { try { setOpts(await api.searchCustomers(text)); setOpen(true); } catch {} }, 220);
  }

  if (value) {
    return (
      <div className="lg-flex lg-items-center lg-justify-between lg-customer-typeahead__box-bg-brand-wash-bordered">
        <span className="lg-fs-base"><b>{value.label}</b></span>
        <button className="lg-btn--sm" onClick={() => { onChange(null); setQ(''); setOpts([]); }}>Change</button>
      </div>
    );
  }

  const typed = q.trim();
  return (
    <div className="lg-customer-typeahead__box-relative">
      <input {...(field || {})} className="lg-input" value={q} {...keys.inputProps} onChange={(e) => search(e.target.value)}
        onFocus={() => (opts.length || typed) && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        placeholder={placeholder || 'Search customers by name, ID, email or mobile…'} />
      {open && (typed.length >= 1) && (
        <FloatList className="lg-customer-typeahead__floatlist-i1" maxHeight={240}>
          {opts.length > 0 && (
            <div {...keys.listProps} aria-label="Matching customers">
              {opts.map((o, i) => {
                const sub = [o.mobile, o.email, o.address].filter(Boolean).join('  ·  ');
                return (
                <div key={o.id} {...keys.optionProps(i)}
                  className={`lg-menu-item lg-block lg-menu-item--option${i === keys.active ? ' lg-menu-item--active' : ''}`}
                  onMouseDown={() => pick(o)}>
                  <div className="lg-fs-md"><b>{o.name}</b> <span className="lg-text-muted lg-fw-400">· {o.customerNumber}</span></div>
                  {sub && <div className="lg-fs-sm lg-text-muted lg-mt-0 lg-pl-5">{sub}</div>}
                </div>
              ); })}
            </div>
          )}
          {/* Creating a customer is an action, not one of the suggestions, so it
              is a real button below the list rather than a fourth "option" that
              only a mouse could reach. */}
          <button type="button" className="lg-menu-item lg-block lg-w-full lg-text-left lg-text-brand lg-fw-600 lg-customer-typeahead__btn-bg-none-borderless"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setOpen(false); setCreating(typed); }}>
            <span aria-hidden="true">＋ </span>Create new customer: “{typed}”
          </button>
        </FloatList>
      )}

      {creating !== null && (
        <CustomerForm customerId={null} initialName={creating}
          onClose={() => setCreating(null)}
          onSaved={() => setCreating(null)}
          onCreated={(id, name) => { onChange({ customerId: id, label: name }); setCreating(null); setQ(''); setOpts([]); }} />
      )}
    </div>
  );
}
