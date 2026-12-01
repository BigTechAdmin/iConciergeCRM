import { useEffect, useId, useRef, useState } from 'react';
import { BankVerificationCard } from './VendorIntegrations';
import { DIcon } from './DashKit';
import { api } from './api';
import { useDialog, useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { fmtMoney, useFlash } from './ui';
import { EntityGrid } from './EntityGrid';
import { CustomerForm } from './CustomerForm';
import { CustomerView } from './CustomerView';
import { CustomerProperties } from './CustomerProperties';
import { CustomerMerge } from './CustomerMerge';
import { DuplicateCustomers } from './DuplicateCustomers';
import { holdsPermission } from './permissions';
import { FieldDesigner } from './FieldDesigner';
import { ImportExportWizard } from './ImportExportWizard';
import { Drawer } from './Drawer';
import { ServiceRequestCreateModal } from './ServiceRequestsWorkspace';
import { BookingForm as WasteBookingForm } from './WasteWorkspace';
import { BookingForm as VenueBookingForm } from './VenueWorkspace';
import type { MenuAction } from './App';
import './styles/screens/batch5.css';

// The `IMPLEMENTED` set and the `FUTURE_LABEL` "module coming soon" map that
// used to live here are gone. Every action in the ALL_CUSTOMERS row-action menu
// — including the venue and waste bookings those labels named — has a real
// handler in `onAction` below, so the fallback branch they fed was unreachable
// and the message it carried ("that module is coming soon") was simply untrue.

type Modal =
  | { kind: 'create' } | { kind: 'edit'; id: string } | { kind: 'view'; id: string; tab?: string }
  | { kind: 'properties'; id: string; name: string } | { kind: 'merge'; id?: string } | { kind: 'duplicates' }
  | { kind: 'sr'; id: string; name?: string; mode: 'ai' | 'form' }
  | { kind: 'next_steps'; id: string; name: string }
  | { kind: 'councillors'; id: string; name?: string } | { kind: 'send_sms'; id: string; name?: string }
  | { kind: 'direct_debit'; id: string; name?: string } | { kind: 'password'; id: string; name?: string }
  | { kind: 'book_waste'; id: string; name?: string } | { kind: 'book_venue'; id: string; name?: string }
  | { kind: 'delete'; id: string } | { kind: 'settings' } | { kind: 'fields' } | { kind: 'ie' } | null;

export function CustomerScreen({ action, onReturn, canDesign, can, onOpenApplication, onOpenPermit, onOpenProperty, onBookWaste, onBookVenue, onLogHardship, onBookAppointment }: { action: MenuAction | null; onReturn?: (nav: string) => void; canDesign?: boolean; can?: (p: string) => boolean; onOpenApplication?: (id: string) => void; onOpenPermit?: (id: string) => void; onOpenProperty?: (id: string) => void; onBookWaste?: (id: string, name?: string) => void; onBookVenue?: (id: string, name?: string) => void; onLogHardship?: (id: string, name?: string) => void; onBookAppointment?: (id: string, name?: string) => void }) {
  // A navigation STACK, so screens opened from other screens (e.g. 360° → Manage
  // properties) get a Back arrow that returns to where you came from, while the
  // × still closes the whole thing.
  const [stack, setStack] = useState<Modal[]>([]);
  const modal = stack.length ? stack[stack.length - 1] : null;
  const open = (m: Modal) => setStack([m]);              // fresh flow (from the grid)
  const push = (m: Modal) => setStack((s) => [...s, m]); // go deeper (from a screen)
  const back = () => setStack((s) => s.slice(0, -1));    // return to the previous screen
  const close = () => setStack([]);                       // close everything
  const canBack = stack.length > 1;
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 6-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-flash--page');
  /* A refused delete or password reset used to be flashed into `banner`, which
     is the GREEN one, and the delete confirmation then CLOSED itself, so a
     customer the server would not delete was reported as dealt with and the
     dialog was gone. Failure is its own state, drawn red, and the dialog it
     came from stays open with the message inside it. */
  const [actionErr, setActionErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);
  const flash = (m: string) => { setActionErr(null); setFlash(m); };
  const fail = (m: string) => { setFlash(null); setActionErr(m); };
  const done = (m: string) => { close(); flash(m); reload(); };
  const backOr = canBack ? back : undefined;

  /* Where to go when the screen a shortcut opened is closed (see returnTo in
     App.tsx). Fires once the stack that action opened has emptied. */
  const returnTo = useRef<string | null>(null);
  const hadModal = useRef(false);
  useEffect(() => {
    if (stack.length) { hadModal.current = true; return; }
    if (hadModal.current && returnTo.current) { const r = returnTo.current; returnTo.current = null; hadModal.current = false; onReturn?.(r); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack.length]);
  useEffect(() => {
    if (!action) return;
    returnTo.current = action.returnTo || null;
    if (action.kind === 'fields') open({ kind: 'fields' });
    else if (action.kind === 'export') open({ kind: 'ie' });
    else if (action.kind === 'settings') open({ kind: 'settings' });
    else if (action.kind === 'merge') open({ kind: 'merge' });
    else if (action.kind === 'duplicates') open({ kind: 'duplicates' });
    else if (action.kind === 'create') open({ kind: 'create' });
    else if (action.kind === 'open' && action.id) open({ kind: 'view', id: action.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action?.nonce]);

  async function onAction(code: string, id: string) {
    if (code === 'view') open({ kind: 'view', id });
    else if (code === 'edit') open({ kind: 'edit', id });
    else if (code === 'delete') open({ kind: 'delete', id });
    else if (code === 'merge') open({ kind: 'merge', id });
    // these live now — open the 360° view on the relevant tab
    else if (code === 'show_payments') open({ kind: 'view', id, tab: 'payments' });
    else if (code === 'show_communications') open({ kind: 'view', id, tab: 'communications' });
    else if (code === 'show_service_requests') open({ kind: 'view', id, tab: 'service_requests' });
    /* DELIBERATE, for every `api.customer(id).catch(() => null)` below: the only
       thing being fetched is the customer's NAME, to put in the heading of the
       screen about to open. That screen loads the record itself and reports its
       own failures, so a missed name costs a nicer title and nothing else. */
    else if (code === 'create_service_request' || code === 'ai_service_request') {
      const c = await api.customer(id).catch(() => null);
      open({ kind: 'sr', id, name: c?.fullName, mode: code === 'ai_service_request' ? 'ai' : 'form' });
    }
    // Book into the live Waste / Venue modules, pre-linked to this customer.
    // Open the booking form inline (over the customer screen) so completing it
    // returns to the customer's 360 view rather than jumping to another module.
    else if (code === 'book_waste') { const c = await api.customer(id).catch(() => null); open({ kind: 'book_waste', id, name: c?.fullName }); }
    else if (code === 'create_venue_booking') { const c = await api.customer(id).catch(() => null); open({ kind: 'book_venue', id, name: c?.fullName }); }
    else if (code === 'show_waste_bookings') open({ kind: 'view', id, tab: 'waste' });
    else if (code === 'show_venue_bookings') open({ kind: 'view', id, tab: 'venue_bookings' });
    // Hardship → open the full financial-hardship application in Rates, pre-linked to
    // this customer (matching iConcierge's Hardship action). Falls back to the 360°
    // Applications tab if the jump handler isn't wired.
    else if (code === 'hardship') {
      if (onLogHardship) { const c = await api.customer(id).catch(() => null); onLogHardship(id, c?.fullName); }
      else open({ kind: 'view', id, tab: 'applications' });
    }
    else if (code === 'book_appointment') { if (!onBookAppointment) return; const c = await api.customer(id).catch(() => null); onBookAppointment(id, c?.fullName); }
    else if (code === 'councillors') { const c = await api.customer(id).catch(() => null); open({ kind: 'councillors', id, name: c?.fullName }); }
    else if (code === 'send_sms') { const c = await api.customer(id).catch(() => null); open({ kind: 'send_sms', id, name: c?.fullName }); }
    else if (code === 'direct_debit') { const c = await api.customer(id).catch(() => null); open({ kind: 'direct_debit', id, name: c?.fullName }); }
    /* A drawer, not a six-second message. The password used to appear in the
       flash strip at the top of the register, which clears itself after six
       seconds and is off screen if the officer has scrolled down, so it could
       be gone before anybody read it. The drawer stays until it is closed, and
       offers the emailed one-time link as well. */
    else if (code === 'generate_password') { const c = await api.customer(id).catch(() => null); open({ kind: 'password', id, name: c?.fullName }); }
    else if (code === 'reset_portal_mfa') {
      const c = await api.customer(id).catch(() => null);
      /* Said in full before it is done, because this is the one action on this
         menu that REMOVES a protection the resident chose for themselves. The
         officer is the identity check, so the confirmation names what they are
         about to undo rather than asking "are you sure?". */
      if (await ask({
        title: `Reset two-factor sign-in for ${c?.fullName || 'this customer'}?`,
        consequence: 'They will sign in with their email and password alone until they turn it on again, so the second factor they chose for themselves is gone from the moment you confirm.\n\n'
          + 'Only do this once you are satisfied you are speaking to the account holder. The reset is recorded against the account and the resident is told it happened.',
        confirmLabel: 'Reset two-factor sign-in',
        danger: true,
      }) === null) return;
      try { await api.resetCustomerPortalMfa(id); flash('Two-factor sign-in has been reset. The resident has been told.'); }
      catch (e: any) { fail(e.message || String(e)); }
    }
    else if (code === 'properties') {
      const c = await api.customer(id).catch(() => null);
      open({ kind: 'properties', id, name: c?.fullName || 'this customer' });
    } else {
      // Only reachable if an action is added to the grid metadata without being
      // wired here. Say that plainly rather than inventing a reason for it.
      fail(`“${code}” isn’t available on this screen yet.`);
    }
  }

  async function confirmDelete(id: string) {
    try { await api.deleteCustomer(id); done('Customer deleted.'); }
    catch (e: any) { setFlash(null); setActionErr(e.message || String(e)); }
  }

  return (
    <div>
      {confirmNode}
      {flashRegion}
      {/* Not while the delete confirmation is up: that dialog renders the same
          message inside itself, where the officer's attention is. */}
      {actionErr && modal?.kind !== 'delete' && <div className="lg-err lg-customer-screen__box" role="alert">{actionErr}</div>}
      <EntityGrid viewCode="ALL_CUSTOMERS" createLabel="Create Customer" reloadKey={reloadKey} permModule="customers" can={can}
        onCreate={can && !can('customers.edit') ? undefined : () => open({ kind: 'create' })} onAction={onAction} />

      {modal?.kind === 'create' && <CustomerForm customerId={null} initialFull page canDesign={canDesign} onClose={close} onBack={backOr} onSaved={done} onOpenExisting={(id) => push({ kind: 'edit', id })}
        onCreated={(id, name, message) => { flash(message || 'Customer created.'); reload(); open({ kind: 'next_steps', id, name }); }} />}
      {modal?.kind === 'next_steps' && <CustomerNextSteps id={modal.id} name={modal.name} onClose={close}
        onCreateSr={() => open({ kind: 'sr', id: modal.id, name: modal.name, mode: 'form' })}
        onBookVenue={() => push({ kind: 'book_venue', id: modal.id, name: modal.name })}
        onBookWaste={() => push({ kind: 'book_waste', id: modal.id, name: modal.name })}
        onView={() => open({ kind: 'view', id: modal.id })} />}
      {modal?.kind === 'edit' && <CustomerForm customerId={modal.id} canDesign={canDesign} onClose={close} onBack={backOr} onSaved={done} onOpenExisting={(id) => push({ kind: 'edit', id })} />}
      {modal?.kind === 'view' && <CustomerView customerId={modal.id} initialTab={modal.tab} onClose={close} onBack={backOr} onEdit={() => push({ kind: 'edit', id: modal.id })} onProperties={(name) => push({ kind: 'properties', id: modal.id, name: name || 'this customer' })} onOpenApplication={onOpenApplication} onOpenPermit={onOpenPermit} onOpenProperty={onOpenProperty} onBookWaste={(id, name) => push({ kind: 'book_waste', id, name })} onBookVenue={(id, name) => push({ kind: 'book_venue', id, name })} />}
      {modal?.kind === 'properties' && <CustomerProperties customerId={modal.id} name={modal.name} onClose={close} onBack={backOr} onChanged={reload} />}
      {modal?.kind === 'merge' && <CustomerMerge survivorId={modal.id} onClose={close} onBack={backOr} onDone={done} />}
      {modal?.kind === 'duplicates' && <DuplicateCustomers canMerge={holdsPermission('customers.merge')} onClose={close} onBack={backOr} onDone={done} onOpenCustomer={(id) => push({ kind: 'view', id })} />}
      {modal?.kind === 'sr' && <ServiceRequestCreateModal customerId={modal.id} customerName={modal.name} initialMode={modal.mode} onClose={close} onSaved={(m) => flash(m)} />}
      {modal?.kind === 'councillors' && <CouncillorFlags customerId={modal.id} name={modal.name} onClose={close} onBack={backOr} onSaved={() => done('Councillor status updated.')} />}
      {modal?.kind === 'send_sms' && <SendSms customerId={modal.id} name={modal.name} onClose={close} onBack={backOr} onSent={(to) => done(`SMS sent to ${to}.`)} />}
      {modal?.kind === 'password' && <ResidentPassword customerId={modal.id} name={modal.name} onClose={close} onBack={backOr} />}
      {modal?.kind === 'direct_debit' && <DirectDebit customerId={modal.id} name={modal.name} onClose={close} onBack={backOr} onSaved={() => flash('Direct debit saved.')} />}
      {modal?.kind === 'book_waste' && <WasteBookingForm id={null} initialCustomerId={modal.id} initialCustomerName={modal.name}
        onClose={backOr || close} onSaved={(saved: any) => { backOr ? back() : close(); reload(); flash(`Waste booking ${saved?.bookingNumber ? saved.bookingNumber + ' ' : ''}created${saved?.customerId ? ' — the customer will be notified' : ''}.`); }} />}
      {modal?.kind === 'book_venue' && <VenueBookingForm initialCustomerId={modal.id} initialCustomerName={modal.name}
        onClose={backOr || close} onSaved={() => { backOr ? back() : close(); reload(); flash('Venue booking created — the hirer will be notified, and it’s recorded in their Communications.'); }} />}
      {modal?.kind === 'settings' && <DuplicateSettings onClose={close} onBack={backOr} onSaved={() => done('Duplicate detection settings saved.')} />}
      {modal?.kind === 'fields' && <FieldDesigner entity="customer" onClose={close} onDone={done} />}
      {modal?.kind === 'ie' && <ImportExportWizard viewCode="ALL_CUSTOMERS" entity="customer" entityLabel="Customers" onClose={close} onDone={done} />}

      {modal?.kind === 'delete' && (
        <DeleteCustomerConfirm error={actionErr} onCancel={() => { setActionErr(null); close(); }} onConfirm={() => confirmDelete(modal.id)} />
      )}
    </div>
  );
}

/* The delete confirmation, lifted out of the screen above into its own
 * component so it can hold `useDialog`: the hook has to mount and unmount WITH
 * the dialog, and a hook called from the screen would have run for the whole
 * life of the register instead.
 *
 * As a plain <div> this announced nothing, left focus on the row behind it, let
 * Tab walk out into the covered register and ignored Escape. role="alertdialog"
 * rather than "dialog" because the whole content is a message needing an answer,
 * which is what makes the consequence be read out on open.
 */
function DeleteCustomerConfirm({ error, onCancel, onConfirm }: { error?: string | null; onCancel: () => void; onConfirm: () => void }) {
  const dialog = useDialog(onCancel);
  const titleId = useId();
  const bodyId = useId();
  return (
    <div className="lg-overlay" onClick={onCancel}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1}
        className="lg-p-6 lg-customer-screen__delete-customer-confirm-box" onClick={(e) => e.stopPropagation()}>
        <h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-lg lg-customer-screen__delete-customer-confirm-heading">Delete this customer?</h2>
        <div id={bodyId} className="lg-fs-base lg-mb-5 lg-customer-screen__delete-customer-confirm-box-2">The customer is hidden from the list but kept for history (any property links stay intact). You can’t undo this from here.</div>
        {/* A refused delete leaves this dialog open, so its reason belongs in
            here rather than on the register hidden behind the overlay. */}
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-flex lg-justify-end lg-gap-3">
          <button className="lg-btn--ghost" onClick={onCancel}>Cancel</button>
          <button className="lg-btn lg-customer-screen__button-i1" onClick={onConfirm}>Delete</button>
        </div>
      </div>
    </div>
  );
}

// ---- Post-create "what next?" ---------------------------------------------
// After a customer is created, offer to jump straight into the flows most often
// started at the counter — a service request, a venue booking or a waste
// collection — each pre-linked to the customer just created. Mirrors (and tidies
// up) the iConcierge "Creation Preference" prompt.
function CustomerNextSteps({ id, name, onClose, onCreateSr, onBookVenue, onBookWaste, onView }: {
  id: string; name: string; onClose: () => void; onCreateSr: () => void;
  onBookVenue?: () => void; onBookWaste?: () => void; onView: () => void;
}) {
  const Step = ({ icon, title, desc, onClick }: { icon: string; title: string; desc: string; onClick: () => void }) => (
    <button onClick={onClick} className="lg-flex lg-items-center lg-gap-4 lg-w-full lg-text-left lg-pointer lg-mb-3 lg-customer-screen__customer-next-steps-btn lg-customer-screen__next-step">
      <span className="lg-inline-flex lg-justify-center lg-text-brand lg-customer-screen__customer-next-steps-text"><DIcon k={icon} size={20} /></span>
      <span className="lg-flex-1">
        <span className="lg-block lg-fw-700 lg-text-brand lg-fs-base">{title}</span>
        <span className="lg-block lg-fs-md lg-text-muted lg-mt-1">{desc}</span>
      </span>
      {/* 1.485:1 at var(--lg-blue-150). The chevron says the tile opens something. */}
      <span className="lg-text-muted lg-fs-xl">›</span>
    </button>
  );
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-customer-screen__customer-next-steps-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-items-center lg-gap-3 lg-mb-1">
          <span className="lg-text-success lg-inline-flex"><DIcon k="check-circle" size={22} /></span>
          <h2 id={titleId} className="lg-fw-800 lg-text-brand lg-fs-xl lg-m-0">{name} created</h2>
        </div>
        <div className="lg-fs-base lg-customer-screen__customer-next-steps-box-2">What would you like to do next? Whatever you pick starts pre-linked to this customer — or you can finish here.</div>

        <Step icon="list-check" title="Log a service request" desc="Raise a request or report against this customer" onClick={onCreateSr} />
        {onBookVenue && <Step icon="building" title="Make a venue booking" desc="Book a hall, room or facility for them" onClick={onBookVenue} />}
        {onBookWaste && <Step icon="trash" title="Book a waste collection" desc="Schedule a bin or bulky-waste collection" onClick={onBookWaste} />}
        <Step icon="person" title="Open the customer record" desc="View the full 360° profile" onClick={onView} />

        <div className="lg-flex lg-justify-end lg-mt-2">
          <button className="lg-btn--ghost" onClick={onClose}>Done — nothing more</button>
        </div>
      </div>
    </div>
  );
}

function DuplicateSettings({ onClose, onBack, onSaved }: { onClose: () => void; onBack?: () => void; onSaved: () => void }) {
  const [s, setS] = useState<any>({ duplicateCheck: 'warn', matchEmail: true, matchMobile: true });
  const [error, setError] = useState<string | null>(null);
  /* This form showed its own DEFAULTS when the settings could not be read, so a
     council whose duplicate checking is switched off saw "Warn but allow" and a
     Save would have written that guess over the real setting. */
  useEffect(() => {
    api.customerSettings().then((r) => { setS(r); setError(null); })
      .catch((e: any) => setError(`The current settings could not be loaded, so what is shown below is the default rather than this council's. Do not save until it loads. ${e?.message || ''}`.trim()));
  }, []);
  async function save() {
    try { await api.updateCustomerSettings(s); onSaved(); } catch (e: any) { setError(e.message || String(e)); }
  }
  return (
    <Drawer title="Duplicate Detection" width={460} initialFull page onClose={onClose} onBack={onBack}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" onClick={save}>Save settings</button>
      </>}>
          {error && <div className="lg-err" role="alert">{error}</div>}
          <div className="lg-hint">Decide what happens when a new or edited customer matches an existing one.</div>
          <div className="lg-customer-screen__duplicate-settings-box"/>
          <label className="lg-label">When a match is found</label>
          <select className="lg-input" value={s.duplicateCheck} onChange={(e) => setS({ ...s, duplicateCheck: e.target.value })}>
            <option value="warn">Warn but allow (staff can proceed)</option>
            <option value="block">Block until resolved (strict)</option>
            <option value="off">Off — no checking</option>
          </select>
          <div className="lg-customer-screen__duplicate-settings-box-2"/>
          <label className="lg-label">Match on</label>
          <label className="lg-flex lg-customer-screen__chk"><input type="checkbox" checked={s.matchEmail !== false} onChange={(e) => setS({ ...s, matchEmail: e.target.checked })} /> Email address</label>
          <label className="lg-mt-2 lg-flex lg-customer-screen__chk"><input type="checkbox" checked={s.matchMobile !== false} onChange={(e) => setS({ ...s, matchMobile: e.target.checked })} /> Mobile number (ignores spaces/formatting)</label>
          {/* Resident app sign-up rules (crm-2026-11-05c). Both start off. */}
          <div className="lg-customer-screen__duplicate-settings-box-3"/>
          <label className="lg-label">Resident app sign-up</label>
          <label className="lg-flex lg-customer-screen__chk"><input type="checkbox" checked={s.uniqueResidentMobile === true} onChange={(e) => setS({ ...s, uniqueResidentMobile: e.target.checked })} /> Each new account must have its own mobile number</label>
          <div className="lg-hint lg-ml-6">Stops a second resident account being created with a mobile number the council already holds for another customer, which keeps duplicate names and addresses out of the register. The resident is told the number is already registered and asked to sign in or contact the council.</div>
          <label className="lg-mt-3 lg-flex lg-customer-screen__chk"><input type="checkbox" checked={s.requireEmailVerification === true} onChange={(e) => setS({ ...s, requireEmailVerification: e.target.checked })} /> Residents must confirm their email address before they can use the app</label>
          <div className="lg-hint lg-ml-6">A new resident is emailed a 6-digit code and is not signed in until they type it in. Residents who signed up before this was turned on are asked to confirm the next time they sign in. Email sending must be switched on first, otherwise nobody could receive a code.</div>
    </Drawer>
  );
}

// ---- Councillor / Mayor flags ----------------------------------------------
function CouncillorFlags({ customerId, name, onClose, onBack, onSaved }: { customerId: string; name?: string; onClose: () => void; onBack?: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  /* This was the dangerous one. `.catch(() => setF({ isCouncillor: false,
     isMayor: false }))` presented a failed read as "not a councillor, not the
     mayor" — both boxes unticked — and pressing Update would then have WRITTEN
     that guess, quietly stripping the mayor's own flag. The form is not shown at
     all until the real values are known. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => {
    api.customer(customerId).then((c) => { setF({ isCouncillor: !!c.isCouncillor, isMayor: !!c.isMayor }); setLoadErr(null); })
      .catch((e: any) => { setF(null); setLoadErr(e?.message || String(e)); });
  }, [customerId]);
  if (loadErr) return (
    <Drawer title="Councillors" width={440} initialFull page onClose={onClose} onBack={onBack}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      <div className="lg-err" role="alert">
        Whether {name || 'this customer'} is a councillor or the mayor could not be read, so these flags cannot be
        changed without overwriting what is on file. {loadErr}
      </div>
    </Drawer>
  );
  if (!f) return null;
  async function save() { setBusy(true); setErr(null); try { await api.setCustomerFlags(customerId, f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Councillors" width={440} initialFull page onClose={onClose} onBack={onBack}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Update</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint">Flag whether {name || 'this customer'} is a councillor or the mayor. These flags surface on the customer’s 360° view.</div>
      <div className="lg-customer-screen__duplicate-settings-box-2"/>
      <label className="lg-flex lg-customer-screen__chk"><input type="checkbox" checked={f.isCouncillor} onChange={(e) => setF({ ...f, isCouncillor: e.target.checked })} /> Councillor</label>
      <label className="lg-mt-3 lg-flex lg-customer-screen__chk"><input type="checkbox" checked={f.isMayor} onChange={(e) => setF({ ...f, isMayor: e.target.checked, isCouncillor: e.target.checked ? true : f.isCouncillor })} /> Mayor</label>
    </Drawer>
  );
}

// ---- Send SMS --------------------------------------------------------------
function SendSms({ customerId, name, onClose, onBack, onSent }: { customerId: string; name?: string; onClose: () => void; onBack?: () => void; onSent: (to: string) => void }) {
  const [cust, setCust] = useState<any>(null); const [body, setBody] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const smsForm = useDialogForm();
  /* Swallowing this left the Send button permanently disabled (it needs
     `cust.mobile`) with the reason given nowhere: the officer typed a message
     and could not work out why it would not send. */
  useEffect(() => {
    api.customer(customerId).then((c) => { setCust(c); setErr(null); })
      .catch((e: any) => { setCust(null); setErr(`This customer's mobile number could not be read, so nothing can be sent. ${e?.message || ''}`.trim()); });
  }, [customerId]);
  async function send() {
    setBusy(true); setErr(null);
    try { const r = await api.sendCustomerSms(customerId, body); onSent(r.to); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Send SMS" width={460} initialFull page onClose={onClose} onBack={onBack}
      /* `!cust?.mobile` stays on the button and is not a required field on this
         form: the number belongs to the CUSTOMER'S RECORD, not to this message,
         and the red sentence two lines below says so ("This customer has no
         mobile number on file"), as does the failure sentence when the record
         could not be read at all. There is nothing to type here and nowhere to
         put a cursor — the fix is on the customer, not in this drawer. The
         message's own requiredness is the form's job. */
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{smsForm.whyDisabled}<button {...smsForm.saveButton(send, { busy: busy || !cust?.mobile })} className="lg-btn">Send SMS</button></>}>
      {smsForm.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint">To: {name || 'customer'} {cust?.mobile ? `· ${cust.mobile}` : ''}</div>
      {cust && !cust.mobile && <div className="lg-err lg-mt-2" role="alert">This customer has no mobile number on file.</div>}
      <div className="lg-customer-screen__duplicate-settings-box"/>
      <label className="lg-label" htmlFor={smsForm.id('body')}>Message<RequiredMark /></label>
      <textarea {...smsForm.require('body', 'Message', body)} className="lg-input lg-customer-screen__send-sms-textarea" maxLength={640} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Type your message…" />
      <div className="lg-fs-sm lg-text-muted lg-mt-1">{body.length}/640 · Messages are logged on the customer’s communications timeline.</div>
    </Drawer>
  );
}

// ---- Resident app password -------------------------------------------------
/* Two ways to give a resident a password, chosen by the officer:
 *
 *   Email a one-time link (the default). The resident opens it and chooses
 *   their own password, so nobody else ever knows it. Refused, in words, when
 *   the email cannot go: email not set up, or a test or training copy that
 *   withholds mail. Nothing says "sent" unless it was.
 *
 *   Show a password now, for the counter or the phone. It stays on screen,
 *   with a Copy button, until the drawer is closed.
 *
 * Either one stops the old password working and signs the resident out
 * everywhere, so the drawer says that before anything is pressed. */
function ResidentPassword({ customerId, name, onClose, onBack }: { customerId: string; name?: string; onClose: () => void; onBack?: () => void }) {
  const [cust, setCust] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<'link' | 'show' | null>(null);
  const [link, setLink] = useState<{ to: string; expiresInHours: number } | null>(null);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.customer(customerId).then((c) => setCust(c))
      .catch((e: any) => setErr(`This customer could not be read. ${e?.message || ''}`.trim()));
  }, [customerId]);
  const who = name || cust?.fullName || 'this customer';
  async function sendLink() {
    setBusy('link'); setErr(null); setShown(null); setCopied(false);
    try { const r = await api.sendCustomerPasswordLink(customerId); setLink({ to: r.to, expiresInHours: r.expiresInHours }); }
    catch (e: any) { setLink(null); setErr(e.message || String(e)); }
    finally { setBusy(null); }
  }
  async function showNow() {
    setBusy('show'); setErr(null); setLink(null); setCopied(false);
    try { const r = await api.generateCustomerPassword(customerId); setShown({ email: r.email, password: r.password }); }
    catch (e: any) { setShown(null); setErr(e.message || String(e)); }
    finally { setBusy(null); }
  }
  async function copy() {
    if (!shown) return;
    try { await navigator.clipboard.writeText(shown.password); setCopied(true); }
    catch { setCopied(false); setErr('The password could not be copied automatically. Select it and copy it by hand.'); }
  }
  const done = !!(link || shown);
  return (
    <Drawer title="Resident app password" width={520} initialFull page onClose={onClose} onBack={onBack}
      footer={<button className={done ? 'lg-btn' : 'lg-btn--ghost'} onClick={onClose}>{done ? 'Done' : 'Cancel'}</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint">For {who}{cust?.email ? ` · signs in with ${cust.email}` : ''}</div>
      {cust && !cust.email && <div className="lg-err lg-mt-2" role="alert">This customer has no email address on file. Add one to the customer record first, because the resident signs in to the app with it.</div>}
      <p className="lg-fs-md lg-text-muted lg-customer-screen__resident-password-para">Either choice stops any password they already have from working and signs them out of the app on every device.</p>

      {link && (
        <div role="status" className="lg-banner lg-mt-2">
          A one-time link has been emailed to <strong>{link.to}</strong>. When they open it they choose their own password. It works once and stops working in {link.expiresInHours} hours. This is recorded on their communications timeline.
        </div>
      )}
      {shown && (
        <div role="status" className="lg-p-4 lg-mt-2 lg-customer-screen__resident-password-box lg-customer-screen__div-i2">
          <div className="lg-fs-md lg-mb-2">Give this password to {who}. It is shown only while this drawer is open.</div>
          <div className="lg-fs-md lg-text-muted">Email to sign in with</div>
          <div className="lg-fs-lg lg-fw-600 lg-mb-3">{shown.email}</div>
          <div className="lg-fs-md lg-text-muted">Temporary password</div>
          <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
            <code aria-label="Temporary password" className="lg-fw-700 lg-customer-screen__resident-password-code">{shown.password}</code>
            <button className="lg-btn--ghost" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-3">No email has been sent. Suggest they change it in the app under Account, Change Password, once they are signed in.</div>
        </div>
      )}

      <div className="lg-grid lg-gap-3 lg-mt-4">
        <div className="lg-p-4 lg-customer-screen__resident-password-box-2">
          <div className="lg-fw-600 lg-mb-1">Email a one-time link (recommended)</div>
          <div className="lg-fs-md lg-text-muted lg-mb-3">They choose their own password, so nobody else knows it. Needs email to be set up for this council.</div>
          <button className="lg-btn" aria-busy={busy === 'link'} onClick={() => { if (!busy) sendLink(); }}>{busy === 'link' ? 'Sending…' : link ? 'Send another link' : 'Email the link'}</button>
        </div>
        <div className="lg-p-4 lg-customer-screen__resident-password-box-2">
          <div className="lg-fw-600 lg-mb-1">Show a password now</div>
          <div className="lg-fs-md lg-text-muted lg-mb-3">For the counter or the phone. You read it out or hand it over. Nothing is emailed.</div>
          <button className="lg-btn--ghost" aria-busy={busy === 'show'} onClick={() => { if (!busy) showNow(); }}>{busy === 'show' ? 'Generating…' : shown ? 'Generate a different one' : 'Show a password'}</button>
        </div>
      </div>
    </Drawer>
  );
}

// ---- Direct debit ----------------------------------------------------------
const FREQS = [['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Annual']];
function DirectDebit({ customerId, name, onClose, onBack, onSaved }: { customerId: string; name?: string; onClose: () => void; onBack?: () => void; onSaved: () => void }) {
  const ddForm = useDialogForm();
  const [list, setList] = useState<any[]>([]); const [props, setProps] = useState<any[]>([]);
  const [f, setF] = useState<any>({ frequency: 'monthly' }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  /* Both swallowed. The existing direct debits list is hidden entirely when
     empty, so a failed read looked like a customer with no arrangement at all
     and an officer would have set up a second one over the top. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [verifyId, setVerifyId] = useState<string | null>(null);
  const load = () => {
    api.customerDirectDebits(customerId).then((r) => { setList(r); setLoadErr(null); })
      .catch((e: any) => { setList([]); setLoadErr(`The direct debits already set up for this customer could not be read, so none are listed below. ${e?.message || ''}`.trim()); });
  };
  useEffect(() => {
    load();
    api.customer(customerId).then((c) => setProps(c.properties || []))
      .catch((e: any) => { setProps([]); setLoadErr(`This customer's properties could not be read, so the property list is empty. ${e?.message || ''}`.trim()); });
    /* eslint-disable-next-line */
  }, [customerId]);
  async function save() {
    setBusy(true); setErr(null);
    try { await api.addCustomerDirectDebit(customerId, f); setF({ frequency: 'monthly' }); load(); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  /* Uncaught: a refused cancellation skipped the reload, so a direct debit
     that is still live stayed on screen looking unchanged and nothing said
     the council would keep drawing on it. */
  async function cancel(id: string) {
    if (await ask({
      title: 'Cancel this direct debit?',
      consequence: 'The council stops drawing on the account, so nothing further is deducted and any balance on the linked property becomes payable another way. The arrangement cannot be reinstated: a new direct debit would have to be set up with the account details again.',
      confirmLabel: 'Cancel the direct debit',
      danger: true,
    }) === null) return;
    try { await api.cancelCustomerDirectDebit(id); setErr(null); load(); }
    catch (e: any) { setErr(`This direct debit is still active, the cancellation was refused. ${e?.message || String(e)}`.trim()); }
  }
  return (
    <Drawer title="Direct Debit" width={520} initialFull page onClose={onClose} onBack={onBack}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      <div className="lg-hint">Set up a direct debit for {name || 'this customer'}. For security only the last 3 digits of the account number are stored.</div>
      <div className="lg-customer-screen__duplicate-settings-box"/>
      <label className="lg-label">Property (optional)</label>
      <select className="lg-input" value={f.propertyId || ''} onChange={(e) => setF({ ...f, propertyId: e.target.value || undefined })}>
        <option value="">— not linked to a property —</option>
        {props.map((p: any) => <option key={p.propertyId || p.id} value={p.propertyId || p.id}>{p.address || p.formattedAddress || p.propertyName}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Bank name</label><input className="lg-input" value={f.bankName || ''} onChange={(e) => setF({ ...f, bankName: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={ddForm.id('accountHolder')}>Account holder<RequiredMark /></label><input {...ddForm.require('accountHolder', 'Account holder', f.accountHolder)} className="lg-input" value={f.accountHolder || ''} onChange={(e) => setF({ ...f, accountHolder: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-customer-screen__direct-debit-box"><label className="lg-label">BSB</label><input className="lg-input" value={f.bsb || ''} onChange={(e) => setF({ ...f, bsb: e.target.value })} placeholder="000-000" /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={ddForm.id('accountNumber')}>Account number<RequiredMark /></label><input {...ddForm.require('accountNumber', 'Account number', f.accountNumber)} className="lg-input" value={f.accountNumber || ''} onChange={(e) => setF({ ...f, accountNumber: e.target.value })} placeholder="stored masked" /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Frequency</label><select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{FREQS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-customer-screen__direct-debit-box-2"><label className="lg-label">Amount (optional)</label><input className="lg-input" type="number" value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="full balance" /></div>
      </div>
      <div className="lg-flex lg-items-center lg-gap-3 lg-mt-3">
        <button {...ddForm.saveButton(save, { busy })} className="lg-btn">Create direct debit</button>
        {ddForm.whyDisabled}
      </div>

      {list.length > 0 && <div className="lg-mt-5">
        <div className="lg-label lg-mb-2">Existing direct debits</div>
        {list.map((d) => (
          <div key={d.id} className="lg-flex lg-justify-between lg-items-center lg-customer-screen__direct-debit-box-3">
            <div><b>{d.bankName || 'Account'}</b> {d.accountMasked} · <span className="lg-capitalize">{d.frequency}</span>{d.amount ? ` · ${fmtMoney(d.amount)}` : ''}
              <div className={`lg-fs-sm ${(d.status === 'active') ? 'lg-customer-screen__div-i3--v1a' : 'lg-customer-screen__div-i3--v1b'}`}>{d.status}{d.property ? ` · ${d.property}` : ''}</div></div>
            <span className="lg-flex lg-gap-2">
              {/* Build 39: verify the account with Credit Sense, or record how it was confirmed. */}
              {d.status === 'active' && <button type="button" className="lg-btn--sm" aria-expanded={verifyId === d.id} onClick={() => setVerifyId(verifyId === d.id ? null : d.id)}>Bank verification</button>}
              {d.status === 'active' && <button className="lg-btn--sm lg-text-danger" onClick={() => cancel(d.id)}>Cancel</button>}
            </span>
          </div>
        ))}
        {verifyId && <BankVerificationCard kind="direct_debit" id={verifyId} canVerify />}
      </div>}
    </Drawer>
  );
}
