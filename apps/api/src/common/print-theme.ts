import { BrandTokens } from './brand';

/* =============================================================================
 * The colours a printed council document is drawn in.
 *
 * Nine services rendered print HTML — rate notices, s10.7 certificates,
 * contributions statements, remittance advices, debtor statements, the general
 * purpose financial statements, document templates and knowledge articles — and
 * every one of them wrote #4b2367 into its own <style> block, thirty-one times
 * over. That colour is the product's ABANDONED legacy purple: neither app has
 * used it since the teal, so every rate notice a council posted was branded in a
 * colour that appears nowhere else in the system they bought.
 *
 * The tints around it were the same story: #f2eef7 table headers, #faf7fc panel
 * fills, #e5dced hairlines. All lilac, all hand-picked, none of them derived —
 * so nothing could move them together.
 *
 * This maps the nine derived tokens onto the four roles a printed document
 * actually has. Everything else in a notice — the black body text, the #666
 * captions, the #eee row rules — stays exactly as it is, because it is not
 * brand, it is print typography, and it is legible on a photocopier.
 * ===========================================================================*/

export type PrintTheme = {
  /** Headings, the rule under the masthead, the amount-due figure, the button. */
  brand: string;
  /** Text ON the brand — the print button's label. Always white; see brand.ts. */
  on: string;
  /** Panel fills: the address box, the totals row, a grouped subtotal band. */
  wash: string;
  /** Table header fills — a touch stronger than a panel so the head reads. */
  chip: string;
  /** Hairlines on a brand-tinted surface: a panel border, a section rule. */
  edge: string;
};

export function printTheme(t: BrandTokens): PrintTheme {
  return { brand: t.brand, on: t.brandOn, wash: t.brandWash, chip: t.brandChip, edge: t.brandEdge };
}

/**
 * The "Print / Save as PDF" button, which six of these documents each declared
 * for themselves with the same twelve inline properties and the same hardcoded
 * purple. It is `noprint`, so it never appears on the paper — it exists because
 * these documents open in a browser tab and a council officer needs an obvious
 * way to get them onto a printer.
 */
export function printButton(t: PrintTheme, label = 'Print / Save as PDF'): string {
  return `<div class="noprint" style="margin-top:20px;text-align:center">`
    + `<button onclick="window.print()" style="background:${t.brand};color:${t.on};border:none;`
    + `border-radius:16px;padding:9px 20px;font-size:14px;cursor:pointer">${label}</button></div>`;
}

/**
 * Escape a value for a printed document, in one place.
 *
 * Five services build HTML a council officer prints, and each wrote its own
 * escape or none. Rates, certificates and correspondence escape properly; the
 * invoice, the bill, the chart of accounts, the general ledger and the financial
 * statements interpolated officer-typed text raw: an invoice line description, a
 * journal narration, an account name, a function name.
 *
 * It is officer to officer, and the content security policy on a default install
 * contains what a script could do, so this is not the hole that the resident
 * paths were. It is the one that makes the difference between a document that
 * prints and a document with a stray `<` in it that swallows the rest of the
 * page, which is how an officer first discovers the problem: a rates notice with
 * half its table missing, because somebody typed "3 < 5 days" into a narration.
 *
 * Deliberately the same three characters the rates and certificate paths already
 * escape, so the behaviour of a printed document does not change between modules.
 */
export function escPrint(v: any): string {
  return String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
}
