import { ReactNode, useState } from 'react';
import { CustomerView } from './CustomerView';
import { CustomerForm } from './CustomerForm';
import { CustomerProperties } from './CustomerProperties';
import { PURPLE } from './ui';
import { holdsPermission } from './permissions';
import './styles/screens/batch1.css';

/**
 * Reusable customer drill-in — opens a customer's 360° View from anywhere
 * (e.g. the property cog "Show Customer"), with the same Edit / Manage-properties
 * navigation stack the Customers module uses. Mirrors AssessmentDrawers so every
 * module opens a linked customer the same way.
 */
type Screen =
  | { kind: 'view'; id: string }
  | { kind: 'edit'; id: string }
  | { kind: 'properties'; id: string; name: string };

export function CustomerDrawers({ id, initialTab, onClose, onChanged }: {
  /** Open the 360° view straight on a particular tab (e.g. 'payments'), so a
   *  caller can link to the part of the customer record it actually means. */
  id: string | null; initialTab?: string; onClose: () => void; onChanged?: () => void;
}) {
  const [stack, setStack] = useState<Screen[]>([]);
  // Seed the stack from the incoming id, resetting whenever it changes.
  const [seed, setSeed] = useState<string | null>(null);
  if (id && id !== seed) { setSeed(id); setStack([{ kind: 'view', id }]); }
  if (!id) return null;

  const screen = stack.length ? stack[stack.length - 1] : null;
  const push = (s: Screen) => setStack((st) => [...st, s]);
  const back = () => setStack((st) => st.slice(0, -1));
  const canBack = stack.length > 1;
  const backOr = canBack ? back : undefined;
  const changed = () => onChanged?.();
  const close = () => { setSeed(null); setStack([]); onClose(); };

  if (!screen) return null;
  return (
    <>
      {screen.kind === 'view' && (
        <CustomerView customerId={screen.id} initialTab={initialTab} onClose={close} onBack={backOr}
          onEdit={() => push({ kind: 'edit', id: screen.id })}
          onProperties={(name) => push({ kind: 'properties', id: screen.id, name: name || 'this customer' })} />
      )}
      {screen.kind === 'edit' && (
        <CustomerForm customerId={screen.id} onClose={close} onBack={backOr}
          onSaved={() => { changed(); back(); }}
          onOpenExisting={(cid) => push({ kind: 'edit', id: cid })} />
      )}
      {screen.kind === 'properties' && (
        <CustomerProperties customerId={screen.id} name={screen.name} onClose={close} onBack={backOr} onChanged={changed} />
      )}
    </>
  );
}

/* =============================================================================
 * A CUSTOMER'S NAME ON A TRANSACTION IS A WAY IN, NOT A LABEL.
 *
 * Venue Hire, Waste Bookings, Concierge and Accounts Receivable all draw the
 * customer's name as plain text on records that ARE customer transactions. What
 * that costs is measurable at the front counter: with the hirer on the phone,
 * the officer reads the name off the booking, writes it down, opens Customers,
 * types it back in and hopes there is only one J Nguyen. Three other modules
 * (Service Requests, Building & Planning, Permits & Approvals) had already
 * solved this with an `onOpenCustomer` prop threaded down from App, so this is
 * not a new idea — it is the same idea, reached from four screens App does not
 * hand that prop to.
 *
 * `useCustomerOpener()` is that prop, sourced locally: ONE drawer per screen,
 * opened by name from anywhere inside it, rather than a fifth, sixth, seventh
 * and eighth copy of the CustomerDrawers stack.
 *
 * ---- THE PERMISSION, AND WHY IT IS READ RATHER THAN PASSED ------------------
 * `customers.view` is what the API applies to everything the 360° view reads
 * (see lowcode.query.ts, which maps every `customer`/`portal_` entity to it),
 * so an officer without it gets a drawer of 403s. A waste or venue officer
 * quite reasonably may not hold it, and for them the name staying plain text is
 * the CORRECT behaviour, not a missing feature.
 *
 * It is read through `holdsPermission` rather than threaded as a prop for the
 * reason permissions.ts already sets out for leaf panels: the name is drawn
 * three and four components below the workspace (a grid cell's `render`, a
 * detail drawer's `Row`), and threading `customers.view` through signatures
 * that are otherwise about bookings would put the permission in five places
 * where it means nothing. App publishes the set; this asks it one question.
 *
 * ---- WHAT THIS DOES NOT DO --------------------------------------------------
 * It does not change what is DISPLAYED about the person. The name rendered is
 * exactly the name the cell was already rendering — no customer number, no
 * email, no address is added beside it — and nothing is linked that was not
 * already on the officer's screen. This product's rule is that one person's
 * details are never revealed through another person's record; making a name an
 * officer can already read into a way of opening it does not touch that.
 * ===========================================================================*/

/**
 * One customer drawer for a screen, plus the callback that opens it.
 *
 *   const { openCustomer, customerDrawer } = useCustomerOpener();
 *   …
 *   { key: 'customer', label: 'Customer',
 *     render: (r) => <CustomerNameLink id={r.customerId} name={r.customer} onOpen={openCustomer} /> }
 *   …
 *   {customerDrawer}
 *
 * `openCustomer` is null when the officer cannot view customers, which is what
 * `CustomerNameLink` reads to decide whether there is a control at all.
 */
export function useCustomerOpener(initialTab?: string): {
  openCustomer: ((id: string) => void) | null;
  customerDrawer: ReactNode;
} {
  const [id, setId] = useState<string | null>(null);
  const may = holdsPermission('customers.view');
  return {
    openCustomer: may ? (cid: string) => setId(cid || null) : null,
    customerDrawer: may ? <CustomerDrawers id={id} initialTab={initialTab} onClose={() => setId(null)} /> : null,
  };
}

/** The same link the Planning and Service Request screens already draw: the
 *  name, underlined, in the brand colour, with the ↗ that means "this opens
 *  somewhere else". Unchanged from `linkLike` in PlanningWorkspace so the two
 *  read as one control rather than as two conventions. The look is the
 *  lg-customer-drawers__btn-bg-none-borderless class in styles/screens/batch1.css. */

/**
 * A customer's name, as a control that opens them — or as the plain text it was
 * when there is no customer linked to the record, or no permission to open one.
 *
 *  • A real <button>, so it is in the tab order and answers Enter and Space.
 *    The three screens that already do this use a button for the same reason.
 *  • Announced as "Open the customer record for <name>", which says where it
 *    goes and who it goes to, rather than repeating the name on its own (a
 *    screen-reader user listing the controls on a booking register would
 *    otherwise hear forty identical-sounding links).
 *  • `stopPropagation`, because these names sit in grid rows that open the
 *    BOOKING on click. Without it one click would open both, and the customer
 *    drawer would appear on top of a booking nobody asked for.
 *
 * ---- WHY THIS IS A PLAIN FUNCTION AND NOT A COMPONENT -----------------------
 * DataGrid decides which cell becomes the row's "open this record" button by
 * walking each cell's element tree for something already interactive
 * (`holdsControl`), so that it never wraps a control in a control. That walk
 * reads `type` and `props.children`, and it CANNOT see through a component
 * boundary: `<CustomerNameLink/>` is an element whose type is a function and
 * whose children are undefined, so a grid would have reported "no control here"
 * and nested a button inside a button. Not on today's column order — every one
 * of these registers has a reference number first — but a column order is a
 * per-user setting in this product, and an officer who hides the reference
 * column would have found it.
 *
 * Called rather than rendered, the <button> is in the tree the grid walks, so
 * the grid gets the right answer, and it gets the right answer in the other
 * direction too: where there is no customer or no permission this returns plain
 * text, and the row-open button correctly lands on this cell.
 *
 * It uses no hooks, so calling it is not a rules-of-hooks violation; it is a
 * node factory, like `emptyState` in DataGrid.tsx.
 */
export function customerNameLink({ id, name, onOpen, className }: {
  /** The customer's id on this record, or null/undefined where there is none
   *  (a cash-sale booking, an AR debtor that is a business rather than a
   *  customer record). */
  id?: string | null;
  /** Exactly what the cell was already showing. */
  name?: ReactNode;
  /** From `useCustomerOpener`. Null means no permission: no control. */
  onOpen: ((id: string) => void) | null;
  /** Extra classes for the link button. */
  className?: string;
}): ReactNode {
  const shown = name === undefined || name === null || name === '' ? '—' : name;
  if (!id || !onOpen) return shown;
  const label = typeof name === 'string' && name
    ? `Open the customer record for ${name}`
    : 'Open this customer record';
  return (
    <button type="button" aria-label={label} className={`lg-p-0 lg-m-0 lg-text-brand lg-pointer lg-text-left lg-customer-drawers__btn-bg-none-borderless${className ? ' ' + className : ''}`}
      onClick={(e) => { e.stopPropagation(); onOpen(id); }}>{shown} ↗</button>
  );
}

/** The same thing as a component, for a detail row rather than a grid cell —
 *  where nothing is inspecting the tree, so the boundary costs nothing and JSX
 *  reads better. */
export function CustomerNameLink(props: Parameters<typeof customerNameLink>[0]) {
  return <>{customerNameLink(props)}</>;
}
