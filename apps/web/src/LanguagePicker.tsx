import { useEffect, useId, useRef, useState } from 'react';
import { Flag } from './Flag';
import { api } from './api';
import { currentLanguage, offeredLanguages, onLanguageChange, refreshLanguages, setLanguage } from './i18n';

/* =============================================================================
 * CHOOSING A LANGUAGE (build 22). On the sign-in screen and in the account
 * menu. The names are shown in their own language and script, so somebody who
 * cannot read English can still find theirs; they are marked translate="no"
 * so they are never themselves translated. Signed in, the choice is saved
 * against the staff member and follows them to any computer.
 * ===========================================================================*/
export function LanguagePicker({ signedIn = false, className = '' }: { signedIn?: boolean; className?: string }) {
  const [langs, setLangs] = useState(offeredLanguages());
  const [cur, setCur] = useState(currentLanguage());
  useEffect(() => {
    const off = onLanguageChange((c) => { setCur(c); setLangs(offeredLanguages()); });
    refreshLanguages().then(setLangs).catch(() => undefined);
    if (signedIn) api.i18nMe().then((r: any) => { if (r?.language && r.language !== currentLanguage()) setLanguage(r.language); }).catch(() => undefined);
    return off;
  }, [signedIn]);
  if (langs.length < 2) return null;
  const choose = (code: string) => {
    setLanguage(code);
    if (signedIn) api.i18nSetMe(code).catch(() => undefined);
  };
  /* Build 39 (Changes for Claude version 9): a flag to the left of every language. A native
     <select> can show text only, so this is a list box of its own, with the keyboard behaviour
     of one (arrows, Home, End, Enter, Escape). */
  const all = [{ code: 'en', nativeName: 'English', flagCode: langs.find((l) => l.code === 'en')?.flagCode || 'au' }, ...langs.filter((l) => l.code !== 'en')];
  return <LangList className={className} items={all} current={cur} onChoose={choose} />;
}

function LangList({ items, current, onChoose, className }: { items: Array<{ code: string; nativeName: string; flagCode?: string | null }>; current: string; onChoose: (c: string) => void; className: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const cur = items.find((l) => l.code === current) || items[0];
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  const pick = (i: number) => { const l = items[i]; if (l) onChoose(l.code); setOpen(false); btn.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setActive(Math.max(0, items.indexOf(cur))); setOpen(true); return; }
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(items.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(active); }
  };
  return (
    <div ref={box} className={`lg-langpick lg-fs-sm ${className}`}>
      <span id={`${id}-l`}>Language</span>
      <button ref={btn} type="button" className="lg-langpick__btn" aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-l ${id}-v`}
        aria-controls={open ? `${id}-list` : undefined} aria-activedescendant={open ? `${id}-o${active}` : undefined}
        onClick={() => { setActive(Math.max(0, items.indexOf(cur))); setOpen((o) => !o); }} onKeyDown={onKey}>
        <span className="lg-langpick__btn-in" id={`${id}-v`} translate="no"><Flag code={cur?.flagCode} />{cur?.nativeName}</span><span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-labelledby={`${id}-l`} className="lg-langpick__list" translate="no">
          {items.map((l, i) => (
            <li key={l.code} id={`${id}-o${i}`} role="option" aria-selected={l.code === current}
              className={`lg-langpick__opt${i === active ? ' lg-langpick__opt--active' : ''}`}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(i); }}>
              <Flag code={l.flagCode} />{l.nativeName}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Signed in, the language saved against the staff member is applied. */
export function StaffLanguageSync() {
  useEffect(() => {
    refreshLanguages().then(() => api.i18nMe()).then((r: any) => { if (r?.language && r.language !== currentLanguage()) setLanguage(r.language); }).catch(() => undefined);
  }, []);
  return null;
}
