import { HTMLAttributes, ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cssVars } from './ui';

/**
 * A suggestion list that is drawn ON TOP OF THE PAGE, under the box it belongs to.
 *
 * Every typeahead in the product (request types, properties, customers,
 * addresses) used to draw its list as `position: absolute` inside the form. In a
 * dialog, a drawer or a grid that list was clipped by whatever scrolled or
 * hid its overflow, and it sat underneath sticky headers, so testers saw a list
 * that was cut off after five rows or that showed nothing they could click.
 *
 * FloatList measures the element it is placed in (the same `position: relative`
 * wrapper the old absolute list used) and renders its children through a portal
 * to the body, fixed under that wrapper, the same width, above every drawer and
 * menu. It opens upwards when there is not room below, it scrolls when the list
 * is longer than the room it has, and it follows the box as the page scrolls.
 *
 * Use it in place of the absolute div: put it where the list was, give the
 * look (background, border, shadow, corners) as a class in `className`, and the
 * longest it may grow as `maxHeight`. Its place on the page is the lg-float-list
 * class, fed by custom properties (10 November: no inline styles).
 */
export function FloatList({ className, children, maxHeight = 320, ...rest }: {
  className?: string; children: ReactNode; maxHeight?: number;
} & Omit<HTMLAttributes<HTMLDivElement>, 'style' | 'children' | 'className'>) {
  const marker = useRef<HTMLSpanElement>(null);
  const [rect, setRect] = useState<{ left: number; top: number; bottom: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = marker.current?.parentElement;
    if (!anchor) return;
    const update = () => {
      const r = anchor.getBoundingClientRect();
      setRect({ left: r.left, top: r.top, bottom: r.bottom, width: r.width });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(anchor);
    return () => { window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); ro?.disconnect(); };
  }, []);

  const cap = maxHeight;
  let box: Record<`--lg-${string}`, string> | null = null;
  if (rect) {
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const up = below < Math.min(cap, 160) && above > below;
    const room = Math.max(80, Math.min(cap, up ? above : below));
    box = up
      ? ({ '--lg-fl-left': `${rect.left}px`, '--lg-fl-width': `${rect.width}px`, '--lg-fl-bottom': `${window.innerHeight - rect.top + 2}px`, '--lg-fl-max': `${room}px` })
      : ({ '--lg-fl-left': `${rect.left}px`, '--lg-fl-width': `${rect.width}px`, '--lg-fl-top': `${rect.bottom + 2}px`, '--lg-fl-max': `${room}px` });
  }
  return (
    <>
      <span ref={marker} hidden />
      {box && createPortal(
        <div {...rest} data-floatlist="" className={`lg-float-list${className ? ' ' + className : ''}`} style={cssVars(box)}
          /* KEEP THE FOCUS IN THE BOX THAT OPENED THE LIST (13 November staff
             testing: a request type could not be chosen). Every list here
             closes when its input loses focus, on a short timer. Pressing on
             the list, or on its scroll bar to reach a type further down, took
             the focus off the input, so the list closed under the pointer
             before the choice landed. Pressing on the list no longer moves the
             focus, unless what is pressed is itself a box to type in. */
          onMouseDown={(e) => { const t = e.target as HTMLElement; if (!t.closest('input, textarea, select')) e.preventDefault(); rest.onMouseDown?.(e); }}>
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
