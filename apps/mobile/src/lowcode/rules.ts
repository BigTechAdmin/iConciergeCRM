/* Client-side mirror of the server's safe rule engine (apps/api/.../lowcode.rules.ts).
 * Structured conditions + effects only — never eval / customer code. The SERVER
 * re-evaluates on submit and is authoritative; this is for live UI behaviour. */

export const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'phone', 'checkbox', 'select', 'radio', 'signature'];

export interface ScreenNode {
  type: string;
  key?: string;
  label?: string;
  text?: string;
  title?: string;
  required?: boolean;
  readonly?: boolean;
  visible?: boolean;
  options?: string[];
  placeholder?: string;
  helpText?: string;
  children?: ScreenNode[];
  [k: string]: any;
}
export interface ScreenRule { when: any; effects: { target: string; action: string; value?: any }[] }
export interface FieldState { visible: boolean; required: boolean; readonly: boolean }

const isEmpty = (v: any) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0) || v === false;

function evalCondition(cond: any, data: Record<string, any>): boolean {
  if (!cond || typeof cond !== 'object') return false;
  if (Array.isArray(cond.all)) return cond.all.every((c: any) => evalCondition(c, data));
  if (Array.isArray(cond.any)) return cond.any.some((c: any) => evalCondition(c, data));
  if (!cond.field) return false;
  const v = data[cond.field];
  switch (cond.op) {
    case 'eq': return v === cond.value;
    case 'ne': return v !== cond.value;
    case 'in': return Array.isArray(cond.value) && cond.value.includes(v);
    case 'nin': return Array.isArray(cond.value) && !cond.value.includes(v);
    case 'empty': return isEmpty(v);
    case 'notEmpty': return !isEmpty(v);
    case 'gt': return Number(v) > Number(cond.value);
    case 'lt': return Number(v) < Number(cond.value);
    default: return false;
  }
}

export function collectFields(node: ScreenNode | undefined, acc: ScreenNode[] = []): ScreenNode[] {
  if (!node) return acc;
  if (node.key && FIELD_TYPES.includes(node.type)) acc.push(node);
  for (const c of node.children || []) collectFields(c, acc);
  return acc;
}

export function computeFieldStates(layout: ScreenNode, rules: ScreenRule[], data: Record<string, any>): Record<string, FieldState> {
  const state: Record<string, FieldState> = {};
  for (const f of collectFields(layout)) {
    state[f.key as string] = { visible: f.visible !== false, required: !!f.required, readonly: !!f.readonly };
  }
  for (const rule of rules || []) {
    if (!evalCondition(rule.when, data)) continue;
    for (const eff of rule.effects || []) {
      const s = state[eff.target];
      if (!s) continue;
      if (eff.action === 'show') s.visible = true;
      else if (eff.action === 'hide') s.visible = false;
      else if (eff.action === 'require') s.required = true;
      else if (eff.action === 'optional') s.required = false;
      else if (eff.action === 'readonly') s.readonly = true;
      else if (eff.action === 'editable') s.readonly = false;
    }
  }
  return state;
}
