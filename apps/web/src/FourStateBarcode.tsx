/**
 * Renders an Australia Post 4-State Customer Barcode from a bar-state string
 * (each character F/A/D/T). F = full bar, A = ascender+tracker, D =
 * tracker+descender, T = tracker only.
 */
export function FourStateBarcode({ bars, unit = 3, barW = 1.7, gap = 1.7 }: { bars: string; unit?: number; barW?: number; gap?: number }) {
  if (!bars) return null;
  const tracker = unit, full = unit * 3, mid = full; // ascender zone above the tracker baseline
  const totalH = full + full;
  let x = 0;
  const rects = [...bars].map((s, i) => {
    let y = 0, h = 0;
    if (s === 'F') { y = mid - full; h = full + full; }
    else if (s === 'A') { y = mid - full; h = full + tracker; }
    else if (s === 'D') { y = mid - tracker; h = tracker + full; }
    else { y = mid - tracker; h = tracker + tracker; }
    const rx = x; x += barW + gap;
    return <rect key={i} x={rx} y={y} width={barW} height={h} fill="var(--lg-grey-900)" />;
  });
  const w = Math.max(0, x - gap);
  return (
    <svg width={w} height={totalH} viewBox={`0 0 ${w} ${totalH}`} className="lg-block" role="img" aria-label="Australia Post 4-State barcode">
      {rects}
    </svg>
  );
}
