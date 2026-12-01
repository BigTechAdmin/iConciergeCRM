import { useEffect, useState } from 'react';

/* =============================================================================
 * THE CHOICES OF A "SELECT" FIELD, ONE BOX PER CHOICE (11 November, Changes
 * for Claude v1: "a space is not being allowed in the Custom select fields
 * wording ... Lefthand Side Lane can only be entered as LefthandSideLane. In
 * general, when adding Custom intake fields in any screen, choosing select
 * should allow for phrases").
 *
 * The cause was the same in every screen that had it: the box showed the
 * TRIMMED choice, so the space typed at the end of "Lefthand " was removed
 * before the next letter arrived. Each editor tidied as you typed. This one
 * keeps exactly what is in each box while you type, and hands the parent the
 * tidied list (each choice trimmed, empty boxes left out). The parent's copy is
 * only read back into the boxes when it changes from outside (a different
 * record opened), never from our own typing.
 *
 * `noCommas`: for fields stored as one comma-separated string, a comma inside a
 * choice would split it in two on the way back, so it becomes a space.
 * ===========================================================================*/
const tidy = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function ChoiceList({ value, onChange, label, noCommas = false, disabled = false }: {
  value: string[];
  onChange: (next: string[]) => void;
  /** What the field is called, for the heading and for each box's accessible name. */
  label?: string;
  noCommas?: boolean;
  disabled?: boolean;
}) {
  const [boxes, setBoxes] = useState<string[]>(() => (value.length ? [...value] : ['']));
  useEffect(() => {
    if (!same(tidy(boxes), tidy(value))) setBoxes(value.length ? [...value] : ['']);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.join('\u0001')]);
  const commit = (next: string[]) => { setBoxes(next); onChange(tidy(next)); };
  const name = label ? `“${label}”` : 'this field';
  return (
    <div className="lg-choice-list">
      <div className="lg-fs-sm lg-text-muted lg-choice-list__head">Choices offered for {name}. Spaces are fine, for example &ldquo;Left hand side lane&rdquo;.</div>
      {boxes.map((o, j) => (
        <div key={j} className="lg-flex lg-gap-2 lg-mb-1">
          <input className="lg-input lg-m-0 lg-flex-1" aria-label={`Choice ${j + 1} for ${name}`} value={o} placeholder="A choice" disabled={disabled}
            onChange={(e) => { const next = [...boxes]; next[j] = noCommas ? e.target.value.replace(/,/g, ' ') : e.target.value; commit(next); }} />
          <button type="button" className="lg-btn--ghost lg-choice-list__remove" aria-label={`Remove choice ${j + 1}`} title="Remove this choice" disabled={disabled}
            onClick={() => { const next = boxes.filter((_, k) => k !== j); commit(next.length ? next : ['']); }}><span aria-hidden="true">×</span></button>
        </div>
      ))}
      <button type="button" className="lg-btn--ghost lg-fs-sm lg-choice-list__add" disabled={disabled} onClick={() => setBoxes([...boxes, ''])}>+ Add a choice</button>
    </div>
  );
}

/** For fields stored as one comma-separated string. */
export const choicesFromCsv = (s: unknown): string[] => (Array.isArray(s) ? s.map(String) : String(s || '').split(',')).map((x) => x.trim()).filter(Boolean);
export const choicesToCsv = (xs: string[]) => xs.join(',');
