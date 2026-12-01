/* =============================================================================
 * Low-code metadata: the safe, shared model + rule engine.
 *
 * NO customer-provided JavaScript, SQL or `eval` is ever executed. Conditional
 * behaviour is expressed as STRUCTURED data (conditions + effects) and evaluated
 * by this interpreter, which is the same shape on the server (authoritative) and
 * in the React Native renderer. Components are checked against an allow-list.
 * ===========================================================================*/

// ---- Allow-listed component types ------------------------------------------
export const CONTAINER_TYPES = ['screen', 'section', 'row', 'column', 'grid', 'tabs', 'card'] as const;
/* 'signature' (build 45, FRM-05): drawn or typed, with the signer's name, time, IP, device and a hash of the submission, recorded by the server. */
export const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'phone', 'checkbox', 'select', 'radio', 'signature'] as const;
export const STATIC_TYPES = ['heading', 'static', 'divider'] as const;
export const ALL_TYPES = [...CONTAINER_TYPES, ...FIELD_TYPES, ...STATIC_TYPES];

export type FieldType = (typeof FIELD_TYPES)[number];

export interface Node {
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
  children?: Node[];
  [k: string]: any;
}

export interface Condition {
  field?: string;
  op?: 'eq' | 'ne' | 'in' | 'nin' | 'empty' | 'notEmpty' | 'gt' | 'lt';
  value?: any;
  all?: Condition[];
  any?: Condition[];
}
export interface Effect {
  target: string;
  action: 'show' | 'hide' | 'require' | 'optional' | 'readonly' | 'editable' | 'setValue';
  value?: any;
}
export interface Rule { when: Condition; effects: Effect[] }

export interface FieldState { visible: boolean; required: boolean; readonly: boolean }

const isEmpty = (v: any) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0) || v === false;

/** Evaluate a single (possibly nested all/any) condition against form data. */
export function evalCondition(cond: Condition, data: Record<string, any>): boolean {
  if (!cond || typeof cond !== 'object') return false;
  if (Array.isArray(cond.all)) return cond.all.every((c) => evalCondition(c, data));
  if (Array.isArray(cond.any)) return cond.any.some((c) => evalCondition(c, data));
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

/** Collect all field nodes (type in FIELD_TYPES) from a layout tree. */
export function collectFields(node: Node | undefined, acc: Node[] = []): Node[] {
  if (!node) return acc;
  if (node.key && (FIELD_TYPES as readonly string[]).includes(node.type)) acc.push(node);
  for (const c of node.children || []) collectFields(c, acc);
  return acc;
}

/**
 * Compute the effective state (visible/required/readonly) of every field, by
 * starting from each field's declared defaults and applying the effects of every
 * rule whose condition currently matches. Deterministic and side-effect free.
 */
export function computeFieldStates(layout: Node, rules: Rule[], data: Record<string, any>): Record<string, FieldState> {
  const fields = collectFields(layout);
  const state: Record<string, FieldState> = {};
  for (const f of fields) {
    state[f.key as string] = { visible: f.visible !== false, required: !!f.required, readonly: !!f.readonly };
  }
  for (const rule of rules || []) {
    if (!evalCondition(rule.when, data)) continue;
    for (const eff of rule.effects || []) {
      const s = state[eff.target];
      if (!s) continue;
      switch (eff.action) {
        case 'show': s.visible = true; break;
        case 'hide': s.visible = false; break;
        case 'require': s.required = true; break;
        case 'optional': s.required = false; break;
        case 'readonly': s.readonly = true; break;
        case 'editable': s.readonly = false; break;
        // setValue is applied by the renderer, not here.
      }
    }
  }
  return state;
}

// ---- Metadata validation (structural + allow-list) -------------------------
export interface ValidationResult { ok: boolean; errors: string[] }

export function validateScreen(layout: any, rules: any): ValidationResult {
  const errors: string[] = [];
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
    return { ok: false, errors: ['Layout must be an object with a component tree.'] };
  }
  const seenKeys = new Set<string>();

  const walk = (node: any, path: string) => {
    if (!node || typeof node !== 'object') { errors.push(`${path}: not a component object`); return; }
    if (!node.type || typeof node.type !== 'string') { errors.push(`${path}: missing component "type"`); return; }
    if (!ALL_TYPES.includes(node.type)) { errors.push(`${path}: unsupported component type "${node.type}"`); return; }
    if ((FIELD_TYPES as readonly string[]).includes(node.type)) {
      if (!node.key || typeof node.key !== 'string') errors.push(`${path}: field of type "${node.type}" needs a "key"`);
      else {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(node.key)) errors.push(`${path}: field key "${node.key}" must be alphanumeric/underscore`);
        if (seenKeys.has(node.key)) errors.push(`${path}: duplicate field key "${node.key}"`);
        seenKeys.add(node.key);
      }
      if ((node.type === 'select' || node.type === 'radio') && (!Array.isArray(node.options) || node.options.length === 0)) {
        errors.push(`${path}: "${node.type}" field "${node.key}" needs a non-empty options list`);
      }
    }
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) { errors.push(`${path}: children must be an array`); }
      else node.children.forEach((c: any, i: number) => walk(c, `${path}.children[${i}]`));
    }
  };
  walk(layout, 'layout');

  // Rules
  if (rules !== undefined && rules !== null) {
    if (!Array.isArray(rules)) errors.push('Rules must be an array.');
    else rules.forEach((r: any, i: number) => {
      if (!r || typeof r !== 'object') { errors.push(`rules[${i}]: not an object`); return; }
      if (!r.when || typeof r.when !== 'object') errors.push(`rules[${i}]: missing "when" condition`);
      if (!Array.isArray(r.effects) || r.effects.length === 0) errors.push(`rules[${i}]: needs at least one effect`);
      for (const eff of r.effects || []) {
        if (!eff.target || !seenKeys.has(eff.target)) errors.push(`rules[${i}]: effect target "${eff.target}" is not a field on this screen`);
        if (!['show', 'hide', 'require', 'optional', 'readonly', 'editable', 'setValue'].includes(eff.action)) errors.push(`rules[${i}]: unknown effect action "${eff.action}"`);
      }
    });
  }

  return { ok: errors.length === 0, errors };
}
