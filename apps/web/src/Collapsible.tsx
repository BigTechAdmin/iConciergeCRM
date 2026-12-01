import { useState, ReactNode } from 'react';
import './styles/screens/batch4.css';

/**
 * A collapsible section with a clickable header. Used to break long forms into
 * panels the user can open one at a time, so a screen never feels overwhelming.
 */
export function Collapsible({ title, subtitle, defaultOpen = false, children }: {
  title: string; subtitle?: string; defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="lg-mb-3 lg-collapsible__card">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className={`lg-w-full lg-flex lg-items-center lg-gap-3 lg-pointer lg-text-left lg-collapsible__button lg-collapsible__button-i1 ${(open) ? 'lg-collapsible__button-i1--v1a' : 'lg-collapsible__button-i1--v1b'}`}>
        <span className={`lg-text-brand lg-fs-sm lg-collapsible__text ${(open) ? 'lg-collapsible__span-i2--v1a' : 'lg-collapsible__span-i2--v1b'}`}>▶</span>
        <span className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-collapsible__text-2">{title}</span>
        {subtitle && <span className="lg-fs-sm lg-text-muted lg-fw-400 lg-ml-auto">{subtitle}</span>}
      </button>
      {open && <div className="lg-p-4">{children}</div>}
    </div>
  );
}
