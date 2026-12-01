/**
 * Tiny, safe arithmetic evaluator for calculated fields — NO eval/Function.
 * Supports numbers, field-code variables, + - * / % and parentheses.
 * Unknown identifiers resolve to 0; division by zero yields 0.
 */
export function evaluateExpression(expr: string, vars: Record<string, number>): number | null {
  if (!expr) return null;
  const tokens: string[] = [];
  const re = /[0-9]*\.?[0-9]+|[A-Za-z_][A-Za-z0-9_]*|[()+\-*/%]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) tokens.push(m[0]);
  if (!tokens.length) return null;

  const prec: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };
  const out: (number | string)[] = [];
  const ops: string[] = [];
  for (const t of tokens) {
    if (/^[0-9.]+$/.test(t)) out.push(parseFloat(t));
    else if (/^[A-Za-z_]/.test(t)) { const v = Number(vars[t]); out.push(isNaN(v) ? 0 : v); }
    else if (t === '(') ops.push(t);
    else if (t === ')') { while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop()!); ops.pop(); }
    else { while (ops.length && prec[ops[ops.length - 1]] >= prec[t]) out.push(ops.pop()!); ops.push(t); }
  }
  while (ops.length) out.push(ops.pop()!);

  const st: number[] = [];
  for (const t of out) {
    if (typeof t === 'number') { st.push(t); continue; }
    const b = st.pop() ?? 0, a = st.pop() ?? 0;
    st.push(t === '+' ? a + b : t === '-' ? a - b : t === '*' ? a * b : t === '%' ? (b === 0 ? 0 : a % b) : (b === 0 ? 0 : a / b));
  }
  const r = st.length ? st[0] : null;
  return r == null || isNaN(r) ? null : Math.round(r * 1e6) / 1e6;
}
