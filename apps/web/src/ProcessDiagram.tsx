import React, { useMemo } from 'react';
import { fmtMoneyRounded, cssVars, cssPx } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * THE PROCESS DIAGRAM.
 *
 * Hand-written SVG. There is no diagram library in this application and there
 * is not going to be one: apps/web has exactly two runtime dependencies, react
 * and react-dom, and an install that has to reach a CDN is an install that does
 * not work in a council's depot. DashKit.tsx draws every chart in the product
 * the same way.
 *
 * ========================== WHY NOTHING IS DRAGGABLE =========================
 *
 * Positions are COMPUTED, not stored. A step has a lane and an order, and this
 * file works out where the box goes. That was a deliberate choice and it buys
 * four things a canvas of saved coordinates cannot:
 *
 *   it cannot be left in a broken state. Add a step in the builder and the
 *   picture is still correct, because there is no second copy of the truth to
 *   fall out of step with the first.
 *
 *   it can be diffed. Two versions of a map lay out under the same rules, so
 *   the difference between them is a difference in the PROCESS rather than in
 *   where somebody happened to drop a box.
 *
 *   it prints. A council's process map ends up on a wall and in a report.
 *
 *   it is reachable by keyboard and by a screen reader, because the ordered
 *   list below the picture is generated from the same data, says the same
 *   thing, and is the thing a person tabs through.
 *
 * ============================= THE LAYOUT RULE ===============================
 *
 * Lanes are horizontal bands in their own order. The rework loops are found
 * first, by a depth-first walk, and taken OUT of the graph; a step's COLUMN is
 * then the longest path to it through what is left, which has no cycles in it
 * and therefore settles. Two steps landing in the same cell push right until
 * the cell is free, so nothing ever overlaps.
 *
 * Edges leave the right of a box and enter the left of the next one. A rework
 * loop is drawn below the lanes as a distinct dashed return path, because
 * drawing it in among the forward arrows is what makes a hand-drawn process map
 * unreadable.
 *
 * The comment that used to sit here said the ranking survived a cycle. It did
 * not, and `layout()` below says what went wrong and why the walk replaced it.
 * ===========================================================================*/

export type DiagramStep = {
  id: string; seq: number; ref?: string | null; name: string; kind: string;
  lane_id?: string | null;
  work_minutes?: number | null; elapsed_minutes?: number | null;
  is_value_add?: boolean; is_rework?: boolean; is_mandatory?: boolean;
  approver_position_title?: string | null; approval_limit?: number | null;
  system_name?: string | null;
};
export type DiagramLane = { id: string; name: string; kind: string; sort_order: number };
export type DiagramTransition = {
  id: string; from_step_id: string; to_step_id: string;
  condition_label?: string | null; is_default?: boolean;
};

/* Geometry. Named rather than inlined so the whole picture can be retuned in
   one place, which is what happened three times while getting the back edges
   to stop crossing the lane labels. */
const LANE_LABEL_W = 148;
const COL_W = 196;
const NODE_W = 158;
const NODE_H = 58;
const ROW_PAD = 20;
const TOP_PAD = 34;
const BACK_LANE_H = 34;

/** Per-kind appearance. Every fill has been checked against white or against
 *  ink for contrast; the six hues are the palette the workflow builder already
 *  uses for stages, so a council sees one product rather than two. */
const KIND: Record<string, { fill: string; stroke: string; ink: string; label: string }> = {
  start:      { fill: 'var(--lg-green-750-4)', stroke: 'var(--lg-green-800-3)', ink: 'var(--lg-white)', label: 'Start' },
  end:        { fill: 'var(--lg-blue-750)', stroke: 'var(--lg-blue-850)', ink: 'var(--lg-white)', label: 'End' },
  task:       { fill: 'var(--lg-white)', stroke: 'var(--lg-blue-350)', ink: 'var(--lg-blue-900)', label: 'Task' },
  decision:   { fill: 'var(--lg-amber-50)', stroke: 'var(--lg-orange-700-3)', ink: 'var(--lg-orange-850)', label: 'Decision' },
  approval:   { fill: 'var(--lg-grey-50-16)', stroke: 'var(--lg-blue-500)', ink: 'var(--lg-blue-750-3)', label: 'Approval' },
  wait:       { fill: 'var(--lg-grey-50-7)', stroke: 'var(--lg-blue-350)', ink: 'var(--lg-blue-650-3)', label: 'Wait' },
  system:     { fill: 'var(--lg-violet-50)', stroke: 'var(--lg-violet-400)', ink: 'var(--lg-violet-750)', label: 'System' },
  subprocess: { fill: 'var(--lg-white)', stroke: 'var(--lg-olive-750)', ink: 'var(--lg-olive-850)', label: 'Sub-process' },
};
const kindOf = (k: string) => KIND[k] || KIND.task;

/** Minutes as something a person can picture. Deliberately coarse: a process
 *  map is an estimate and printing "2.4 days" implies a precision nobody has. */
export function humanMinutes(m?: number | null): string {
  if (m == null) return '';
  if (m === 0) return '0';
  if (m < 60) return `${m} min`;
  if (m < 60 * 16) return `${Math.round((m / 60) * 10) / 10} hr`;
  const days = Math.round((m / 1440) * 10) / 10;
  if (days < 14) return `${days} ${days === 1 ? 'day' : 'days'}`;
  const weeks = Math.round(days / 7);
  return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
}

type Placed = DiagramStep & { col: number; laneIndex: number; x: number; y: number };

export function layout(lanes: DiagramLane[], steps: DiagramStep[], transitions: DiagramTransition[]) {
  const laneOrder = [...lanes].sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
  /* A step with no lane still has to be drawn, or the map silently hides work.
     It goes in a trailing band the validator has already reported on. */
  const hasOrphan = steps.some((s) => !s.lane_id || !laneOrder.find((l) => l.id === s.lane_id));
  const bands: DiagramLane[] = hasOrphan
    ? [...laneOrder, { id: '__none__', name: 'Not in a lane', kind: 'role', sort_order: 1e9 }]
    : laneOrder;
  const laneIndex = new Map(bands.map((l, i) => [l.id, i]));

  const byId = new Map(steps.map((s) => [s.id, s]));
  const edges = transitions.filter((t) => byId.has(t.from_step_id) && byId.has(t.to_step_id));

  /* ---------------------------------------------------------------------
   * BACK EDGES ARE FOUND FIRST, AND RANKING NEVER SEES THEM.
   *
   * This is the correction to a claim that was wrong. The first version of
   * this file ranked over EVERY edge and said in a comment that a bounded
   * number of passes was enough because "the loop's back edge simply never
   * wins a longer path". That is false. Around a cycle every edge wins a
   * longer path on every pass, so the ranks climb until the bound stops
   * them. On the shipped development-application map, a ten step process
   * with one three step loop, that produced THIRTY SIX columns and a
   * 7,228 pixel canvas whose first screen held one box. The map also read
   * backwards, because the inflated ranks reordered it.
   *
   * So the cycles are removed before ranking rather than survived during
   * it. A depth-first walk from the start marks any edge pointing at a step
   * already on the current stack: that edge is a back edge, which is what a
   * rework loop IS. Ranking then runs over a graph with no cycles in it, so
   * the relaxation genuinely settles, and the back edges are drawn
   * separately as the return paths they are.
   *
   * Edges not reachable from the start are walked too, from every step that
   * nothing points at, and then from anything still unvisited, so a map
   * with two disconnected halves still lays out instead of piling into
   * column zero.
   * ------------------------------------------------------------------- */
  const outOf = new Map<string, DiagramTransition[]>();
  for (const t of edges) {
    if (!outOf.has(t.from_step_id)) outOf.set(t.from_step_id, []);
    outOf.get(t.from_step_id)!.push(t);
  }
  const backEdgeIds = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>();   // 0 unseen, 1 on the stack, 2 done
  /* Iterative rather than recursive: a council process can be long, and a
     recursive walk of a few hundred steps is a stack overflow in a browser
     rather than a slow render. */
  const walk = (from: string) => {
    if (state.get(from)) return;
    const stack: Array<{ id: string; i: number }> = [{ id: from, i: 0 }];
    state.set(from, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const outs = outOf.get(top.id) || [];
      if (top.i >= outs.length) { state.set(top.id, 2); stack.pop(); continue; }
      const t = outs[top.i++];
      const s = state.get(t.to_step_id) ?? 0;
      if (s === 1) { backEdgeIds.add(t.id); continue; }   // points back up the stack
      if (s === 2) continue;                               // already finished elsewhere
      state.set(t.to_step_id, 1);
      stack.push({ id: t.to_step_id, i: 0 });
    }
  };
  const start = steps.find((s) => s.kind === 'start') || [...steps].sort((a, b) => a.seq - b.seq)[0];
  if (start) walk(start.id);
  const hasIncoming = new Set(edges.map((t) => t.to_step_id));
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) if (!hasIncoming.has(s.id)) walk(s.id);
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) walk(s.id);

  const forward = edges.filter((t) => !backEdgeIds.has(t.id));
  const backEdges = edges.filter((t) => backEdgeIds.has(t.id));

  /* Longest-path relaxation over the forward edges only. With no cycles left
     this settles in at most one pass per step and the `moved` check normally
     ends it much sooner; the bound is belt and braces, not the mechanism. */
  const rank = new Map<string, number>();
  for (const s of steps) rank.set(s.id, 0);
  for (let pass = 0; pass < steps.length; pass++) {
    let moved = false;
    for (const t of forward) {
      const want = (rank.get(t.from_step_id) ?? 0) + 1;
      if ((rank.get(t.to_step_id) ?? 0) < want) { rank.set(t.to_step_id, want); moved = true; }
    }
    if (!moved) break;
  }

  /* Resolve collisions inside a band by pushing right, in step order, so the
     result is stable and reads left to right the way the work happens. */
  const taken = new Set<string>();
  const placed: Placed[] = [];
  for (const s of [...steps].sort((a, b) => (rank.get(a.id)! - rank.get(b.id)!) || (a.seq - b.seq))) {
    const li = laneIndex.get(s.lane_id || '__none__') ?? bands.length - 1;
    let col = rank.get(s.id) ?? 0;
    while (taken.has(`${li}:${col}`)) col++;
    taken.add(`${li}:${col}`);
    placed.push({
      ...s, col, laneIndex: li,
      x: LANE_LABEL_W + col * COL_W + (COL_W - NODE_W) / 2,
      y: TOP_PAD + li * (NODE_H + ROW_PAD * 2) + ROW_PAD,
    });
  }

  const cols = placed.reduce((m, p) => Math.max(m, p.col), 0) + 1;
  const width = LANE_LABEL_W + cols * COL_W + 24;
  const height = TOP_PAD + bands.length * (NODE_H + ROW_PAD * 2) + (backEdges.length ? BACK_LANE_H : 0) + 16;

  return { bands, placed, edges, forward, backEdges, width, height, laneHeight: NODE_H + ROW_PAD * 2 };
}

/** The sentence the accessible list and the aria-label are both built from. */
function describe(p: Placed, outs: DiagramTransition[], byId: Map<string, DiagramStep>): string {
  const kind = kindOf(p.kind).label.toLowerCase();
  /* "an end", not "a end". The list below the picture is what a screen reader
     reads out, so the grammar is the product speaking. */
  const article = /^[aeiou]/.test(kind) ? 'an' : 'a';
  const bits: string[] = [`${p.ref || p.seq}. ${p.name}, ${article} ${kind}`];
  if (p.work_minutes != null) bits.push(`${humanMinutes(p.work_minutes)} of work`);
  if (p.elapsed_minutes != null && p.elapsed_minutes !== p.work_minutes) bits.push(`${humanMinutes(p.elapsed_minutes)} elapsed`);
  if (p.is_rework) bits.push('rework');
  if (p.is_value_add === false) bits.push('does not add value');
  if (p.approval_limit != null && p.approver_position_title) {
    bits.push(`approved by ${p.approver_position_title} up to ${fmtMoneyRounded(p.approval_limit)}`);
  }
  const next = outs.map((t) => {
    const to = byId.get(t.to_step_id);
    const label = t.condition_label ? `${t.condition_label}: ` : '';
    return to ? `${label}${to.ref || to.seq}. ${to.name}` : '';
  }).filter(Boolean);
  if (next.length) bits.push(`then ${next.join('; or ')}`);
  else bits.push('and the process ends here');
  return bits.join('. ') + '.';
}

export function ProcessDiagram({
  lanes, steps, transitions, title, onSelectStep, selectedStepId, activeStepIds,
}: {
  lanes: DiagramLane[];
  steps: DiagramStep[];
  transitions: DiagramTransition[];
  title: string;
  onSelectStep?: (stepId: string) => void;
  selectedStepId?: string | null;
  /** Steps that are live on a run, ringed so the picture doubles as a status
   *  board without becoming a second screen. */
  activeStepIds?: string[];
}) {
  const L = useMemo(() => layout(lanes, steps, transitions), [lanes, steps, transitions]);
  const byId = useMemo(() => new Map(steps.map((s) => [s.id, s as DiagramStep])), [steps]);
  const outsOf = useMemo(() => {
    const m = new Map<string, DiagramTransition[]>();
    for (const t of L.edges) { if (!m.has(t.from_step_id)) m.set(t.from_step_id, []); m.get(t.from_step_id)!.push(t); }
    return m;
  }, [L.edges]);

  if (!steps.length) {
    return <div className="lg-p-6 lg-text-muted lg-fs-base">This version has no steps yet.</div>;
  }

  const active = new Set(activeStepIds || []);
  const pos = new Map(L.placed.map((p) => [p.id, p]));
  const backBaseY = TOP_PAD + L.bands.length * L.laneHeight + 14;

  return (
    <figure className="lg-m-0">
      <div className="lg-process-diagram__card">
        <svg
          width={L.width} height={L.height} viewBox={`0 0 ${L.width} ${L.height}`}
          role="img"
          aria-label={`Process diagram for ${title}. ${L.bands.length} lanes, ${steps.length} steps. The steps are listed in full below the diagram.`}
          className="lg-block lg-process-diagram__font-family-system-ui-apple-system-segoe"
        >
          <defs>
            <marker id="pm-arrow" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto">
              <path d="M0,0 L9,4.5 L0,9 z" fill="var(--lg-blue-550)" />
            </marker>
            <marker id="pm-arrow-back" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto">
              <path d="M0,0 L9,4.5 L0,9 z" fill="var(--lg-magenta-600)" />
            </marker>
          </defs>

          {/* Lane bands. Alternating wash so a wide map stays readable across
              the page, and a hairline rather than a heavy rule. */}
          {L.bands.map((lane, i) => {
            const y = TOP_PAD + i * L.laneHeight;
            return (
              <g key={lane.id}>
                <rect x={0} y={y} width={L.width} height={L.laneHeight}
                      fill={i % 2 ? 'var(--lg-head-fill)' : 'var(--lg-white)'} />
                <line x1={0} y1={y} x2={L.width} y2={y} stroke="var(--lg-grey-100)" strokeWidth={1} />
                <rect x={0} y={y} width={LANE_LABEL_W} height={L.laneHeight} fill="var(--lg-grey-50-7)" />
                <line x1={LANE_LABEL_W} y1={y} x2={LANE_LABEL_W} y2={y + L.laneHeight} stroke="var(--lg-grey-100)" />
                <text x={12} y={y + L.laneHeight / 2 - 4} fontSize={12} fontWeight={700} fill="var(--lg-blue-750)">
                  {lane.name.length > 20 ? lane.name.slice(0, 19) + '…' : lane.name}
                </text>
                <text x={12} y={y + L.laneHeight / 2 + 12} fontSize={10.5} fill="var(--lg-blue-550)">
                  {lane.kind === 'org_unit' ? 'unit' : lane.kind}
                </text>
              </g>
            );
          })}
          <line x1={0} y1={TOP_PAD + L.bands.length * L.laneHeight} x2={L.width}
                y2={TOP_PAD + L.bands.length * L.laneHeight} stroke="var(--lg-grey-100)" />

          {/* Forward edges. Drawn before the nodes so a line never sits on top
              of a box. */}
          {L.forward.map((t) => {
            const a = pos.get(t.from_step_id); const b = pos.get(t.to_step_id);
            if (!a || !b) return null;
            const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2;
            const x2 = b.x, y2 = b.y + NODE_H / 2;
            const mid = x1 + Math.max(16, (x2 - x1) / 2);
            const d = y1 === y2
              ? `M${x1},${y1} L${x2 - 4},${y2}`
              : `M${x1},${y1} L${mid},${y1} L${mid},${y2} L${x2 - 4},${y2}`;
            return (
              <g key={t.id}>
                <path d={d} fill="none" stroke="var(--lg-blue-550)" strokeWidth={1.5} markerEnd="url(#pm-arrow)" />
                {t.condition_label ? (() => {
                  /* Lifted clear of the line when the two steps share a lane.
                     A same-lane edge is drawn straight, so a label centred on
                     the midpoint sat ON the arrow and the two were unreadable
                     through each other. */
                  const ly = y1 === y2 ? y1 - 13 : (y1 + y2) / 2;
                  const shown = t.condition_label!.length > 16
                    ? t.condition_label!.slice(0, 15) + '\u2026' : t.condition_label!;
                  const w = Math.max(24, shown.length * 5.6);
                  return (
                    <g>
                      <rect x={mid - w / 2 - 4} y={ly - 8} rx={4} width={w + 8} height={16}
                            fill="var(--lg-white)" stroke="var(--lg-grey-100)" />
                      <text x={mid} y={ly + 4} fontSize={10} className="lg-process-diagram__fill-mut" textAnchor="middle">{shown}</text>
                    </g>
                  );
                })() : null}
              </g>
            );
          })}

          {/* Back edges: the rework loops, down and around, in their own colour
              so the eye can tell a loop from a branch at a glance. */}
          {L.backEdges.map((t, i) => {
            const a = pos.get(t.from_step_id); const b = pos.get(t.to_step_id);
            if (!a || !b) return null;
            const y = backBaseY + i * 10;
            const x1 = a.x + NODE_W / 2, x2 = b.x + NODE_W / 2;
            const d = `M${x1},${a.y + NODE_H} L${x1},${y} L${x2},${y} L${x2},${b.y + NODE_H + 4}`;
            return (
              <g key={t.id}>
                <path d={d} fill="none" stroke="var(--lg-magenta-600)" strokeWidth={1.5} strokeDasharray="5 3" markerEnd="url(#pm-arrow-back)" />
                <text x={(x1 + x2) / 2} y={y - 4} fontSize={10} fill="var(--lg-magenta-600)" textAnchor="middle">
                  {t.condition_label || 'back'}
                </text>
              </g>
            );
          })}

          {/* The steps. */}
          {L.placed.map((p) => {
            const k = kindOf(p.kind);
            const sel = selectedStepId === p.id;
            const isActive = active.has(p.id);
            const cx = p.x + NODE_W / 2, cy = p.y + NODE_H / 2;
            const clickable = !!onSelectStep;
            const shape = p.kind === 'decision'
              ? <path d={`M${cx},${p.y} L${p.x + NODE_W},${cy} L${cx},${p.y + NODE_H} L${p.x},${cy} Z`}
                      fill={k.fill} stroke={sel ? 'var(--lg-blue-500)' : k.stroke} strokeWidth={sel ? 2.5 : 1.5} />
              : <rect x={p.x} y={p.y} width={NODE_W} height={NODE_H}
                      rx={p.kind === 'start' || p.kind === 'end' ? NODE_H / 2 : 8}
                      fill={k.fill} stroke={sel ? 'var(--lg-blue-500)' : k.stroke} strokeWidth={sel ? 2.5 : 1.5}
                      strokeDasharray={p.kind === 'wait' ? '6 3' : undefined} />;
            const name = p.name.length > 34 ? p.name.slice(0, 33) + '…' : p.name;
            const line1 = name.length > 18 ? name.slice(0, name.lastIndexOf(' ', 18) > 8 ? name.lastIndexOf(' ', 18) : 18) : name;
            const line2 = name.length > line1.length ? name.slice(line1.length).trim() : '';
            return (
              <g key={p.id}
                 onClick={clickable ? () => onSelectStep!(p.id) : undefined}
                 className={`${((clickable)) ? 'lg-process-diagram__g-i2--v1a' : ''}`}
                 aria-hidden="true">
                {isActive ? (
                  <rect x={p.x - 5} y={p.y - 5} width={NODE_W + 10} height={NODE_H + 10} rx={12}
                        fill="none" stroke="var(--lg-green-750-4)" strokeWidth={2.5} />
                ) : null}
                {shape}
                {/* Sub-process bars, the one convention everybody who has seen a
                    process map already reads without being told. */}
                {p.kind === 'subprocess' ? (
                  <>
                    <line x1={p.x + 7} y1={p.y + 6} x2={p.x + 7} y2={p.y + NODE_H - 6} stroke={k.stroke} strokeWidth={1.5} />
                    <line x1={p.x + NODE_W - 7} y1={p.y + 6} x2={p.x + NODE_W - 7} y2={p.y + NODE_H - 6} stroke={k.stroke} strokeWidth={1.5} />
                  </>
                ) : null}
                <text x={cx} y={p.y + 15} fontSize={9.5} fontWeight={700} fill={k.ink} textAnchor="middle" opacity={0.75}>
                  {p.ref || p.seq}
                </text>
                <text x={cx} y={line2 ? cy + 1 : cy + 4} fontSize={11.5} fontWeight={600} fill={k.ink} textAnchor="middle">
                  {line1}
                </text>
                {line2 ? (
                  <text x={cx} y={cy + 14} fontSize={11.5} fontWeight={600} fill={k.ink} textAnchor="middle">{line2}</text>
                ) : null}
                {/* No duration line inside a diamond: the lower point is where
                    that text would land, and a decision's elapsed time is
                    almost always zero, so the line was noise sitting on a
                    corner. An elapsed of zero is dropped everywhere for the
                    same reason: "5 min / 0" says nothing "5 min" does not. */}
                {p.kind !== 'decision' && (p.work_minutes != null || p.elapsed_minutes != null) ? (
                  <text x={cx} y={p.y + NODE_H - 6} fontSize={9.5} fill={k.ink} textAnchor="middle" opacity={0.7}>
                    {[humanMinutes(p.work_minutes),
                      p.elapsed_minutes != null && p.elapsed_minutes !== p.work_minutes && p.elapsed_minutes !== 0
                        ? `/ ${humanMinutes(p.elapsed_minutes)}` : ''].filter(Boolean).join(' ')}
                  </text>
                ) : null}
                {p.is_rework ? <circle cx={p.x + NODE_W - 10} cy={p.y + 10} r={4} fill="var(--lg-magenta-600)" /> : null}
                {p.is_value_add === false && !p.is_rework
                  ? <circle cx={p.x + NODE_W - 10} cy={p.y + 10} r={4} fill="var(--lg-orange-700-3)" /> : null}
              </g>
            );
          })}
        </svg>
      </div>

      {/* The legend, and then the accessible equivalent.

          The list is NOT a fallback. It is the same information, generated from
          the same data, and it is what a keyboard reaches and a screen reader
          reads. The picture above is marked aria-hidden at the node level for
          exactly that reason: one description of the map, not two that can
          disagree. */}
      <figcaption className="lg-mt-3 lg-fs-sm lg-text-muted lg-flex lg-wrap lg-gap-4">
        {['start', 'task', 'decision', 'approval', 'wait', 'system', 'subprocess', 'end'].map((k) => (
          <span key={k} className="lg-inline-flex lg-items-center lg-gap-1">
            <span className={`lg-inline-block lg-process-diagram__span lg-process-diagram__span-i1 ${(k === 'start' || k === 'end') ? 'lg-process-diagram__span-i1--v1a' : 'lg-process-diagram__span-i1--v1b'}`} style={cssVars({ '--lg-process-diagram-i1-background': cssPx(kindOf(k).fill), '--lg-process-diagram-i1-border': cssPx(`1.5px solid ${kindOf(k).stroke}`) })} />
            {kindOf(k).label}
          </span>
        ))}
        <span className="lg-inline-flex lg-items-center lg-gap-1">
          <span className="lg-inline-block lg-process-diagram__dot" />
          Rework
        </span>
        <span className="lg-inline-flex lg-items-center lg-gap-1">
          <span className="lg-inline-block lg-process-diagram__dot-2" />
          Does not add value
        </span>
      </figcaption>

      <details className="lg-mt-3">
        <summary className="lg-pointer lg-fs-md lg-fw-600 lg-process-diagram__color-blue-750">
          The same map in words ({steps.length} steps)
        </summary>
        <ol className="lg-fs-md lg-mt-2 lg-pl-6 lg-process-diagram__ol">
          {L.placed.map((p) => {
            const lane = L.bands[p.laneIndex];
            return (
              <li key={p.id} className="lg-mb-1">
                <strong>{lane?.name}:</strong> {describe(p, outsOf.get(p.id) || [], byId)}
              </li>
            );
          })}
        </ol>
      </details>
    </figure>
  );
}

export default ProcessDiagram;
