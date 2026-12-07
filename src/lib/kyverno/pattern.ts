import type { Obj } from "./types";

export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const esc = (x: string) => x.replace(/[.+^${}()|[\]\\]/g, "\\$&");

/** Kyverno wildcard match: * = any run of characters, ? = one character. */
export function glob(pattern: string, value: string): boolean {
  const re = pattern
    .split("*")
    .map((part) => part.split("?").map(esc).join("."))
    .join(".*");
  return new RegExp(`^${re}$`).test(value);
}

const UNITS: Record<string, number> = {
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** Kubernetes quantity ("100m", "128Mi", "2") as a number, NaN when it is not one. */
export function quantity(v: unknown): number {
  if (typeof v === "number") return v;
  const m = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/.exec(String(v).trim());
  if (!m) return NaN;
  const unit = m[2] ?? "";
  const mult = unit === "" ? 1 : UNITS[unit];
  return mult === undefined ? NaN : Number(m[1]) * mult;
}

function matchTerm(value: unknown, term: string): boolean {
  const m = /^(>=|<=|>|<|!)?\s*(.*)$/.exec(term);
  const op = m?.[1] ?? "";
  const rest = m?.[2] ?? term;
  if (op === ">" || op === "<" || op === ">=" || op === "<=") {
    const a = quantity(value);
    const b = quantity(rest);
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return op === ">" ? a > b : op === "<" ? a < b : op === ">=" ? a >= b : a <= b;
  }
  if (value === null || value === undefined) return op === "!";
  if (typeof value === "object") return rest === "*" || rest === "?*";
  const hit = glob(rest, String(value));
  return op === "!" ? !hit : hit;
}

/** A leaf of a validate pattern: wildcards, !, comparisons, and | / & combinations. */
export function matchScalar(value: unknown, pattern: unknown): boolean {
  if (typeof pattern !== "string") {
    if (pattern === null) return value === null || value === undefined;
    return value === pattern || String(value) === String(pattern);
  }
  return pattern.split("|").some((alt) => alt.split("&").every((term) => matchTerm(value, term.trim())));
}

type Walk = "pass" | "fail" | "skip";
const ANCHOR = /^(=|X|\^|\+|<)?\((.+)\)$/;

function walk(res: unknown, pat: unknown, path: string, out: { path: string | null }): Walk {
  const fail = (p: string): Walk => {
    out.path ??= p;
    return "fail";
  };
  if (Array.isArray(pat)) {
    if (!Array.isArray(res)) return fail(path);
    const first: unknown = pat[0];
    if (first === undefined) return "pass";
    if (isObj(first)) {
      for (const [i, el] of res.entries()) {
        if (walk(el, first, `${path}[${i}]`, out) === "fail") return "fail";
      }
      return "pass";
    }
    for (const [i, el] of res.entries()) {
      if (!pat.some((p) => matchScalar(el, p))) return fail(`${path}[${i}]`);
    }
    return "pass";
  }
  if (isObj(pat)) {
    if (!isObj(res)) return fail(path);
    const entries = Object.entries(pat).map(([k, v]) => {
      const m = ANCHOR.exec(k);
      return { key: m?.[2] ?? k, anchor: m ? (m[1] ?? "()") : "", v };
    });
    // Conditional and global anchors decide whether the rest of this block applies at all.
    for (const { key, anchor, v } of entries) {
      if (anchor !== "()" && anchor !== "<") continue;
      if (!(key in res) || walk(res[key], v, "", { path: null }) !== "pass") return "skip";
    }
    for (const { key, anchor, v } of entries) {
      const at = path ? `${path}.${key}` : key;
      const present = res[key] !== undefined && res[key] !== null;
      if (anchor === "()" || anchor === "<" || anchor === "+") continue;
      if (anchor === "X") {
        if (present) return fail(at);
      } else if (anchor === "^") {
        const list = res[key];
        const one: unknown = Array.isArray(v) ? v[0] : v;
        if (!Array.isArray(list) || !list.some((el) => walk(el, one, "", { path: null }) === "pass")) return fail(at);
      } else if (anchor === "=") {
        if (present && walk(res[key], v, at, out) === "fail") return "fail";
      } else {
        if (!present) return fail(at);
        if (walk(res[key], v, at, out) === "fail") return "fail";
      }
    }
    return "pass";
  }
  return matchScalar(res, pat) ? "pass" : fail(path);
}

/** Checks a resource against a Kyverno validate pattern; `path` is the first field that failed. */
export function matchPattern(resource: unknown, pattern: unknown): { ok: boolean; path: string | null } {
  const out: { path: string | null } = { path: null };
  const r = walk(resource, pattern, "", out);
  return { ok: r !== "fail", path: out.path };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Kubernetes LabelSelector; label values accept Kyverno wildcards. */
export function matchSelector(selector: unknown, labels: Record<string, string>): boolean {
  if (!isObj(selector)) return true;
  const want = selector["matchLabels"];
  if (isObj(want)) {
    for (const [k, v] of Object.entries(want)) {
      const have = labels[k];
      if (have === undefined || !glob(String(v), have)) return false;
    }
  }
  const exprs = selector["matchExpressions"];
  if (Array.isArray(exprs)) {
    for (const e of exprs) {
      if (!isObj(e)) continue;
      const have = labels[String(e["key"])];
      const values = strings(e["values"]);
      const op = String(e["operator"]);
      if (op === "In" && (have === undefined || !values.includes(have))) return false;
      if (op === "NotIn" && have !== undefined && values.includes(have)) return false;
      if (op === "Exists" && have === undefined) return false;
      if (op === "DoesNotExist" && have !== undefined) return false;
    }
  }
  return true;
}

const clean = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(clean);
  if (!isObj(v)) return v;
  const out: Obj = {};
  for (const [k, val] of Object.entries(v)) {
    const m = ANCHOR.exec(k);
    if (m && (m[1] === undefined || m[1] === "<")) continue;
    out[m?.[2] ?? k] = clean(val);
  }
  return out;
};

const conditionsHold = (target: unknown, patch: Obj): boolean => {
  for (const [k, v] of Object.entries(patch)) {
    const m = ANCHOR.exec(k);
    if (!m || (m[1] !== undefined && m[1] !== "<")) continue;
    const key = m[2] ?? k;
    if (!isObj(target) || !(key in target) || !matchPattern(target[key], v).ok) return false;
  }
  return true;
};

const hasCondition = (patch: Obj) =>
  Object.keys(patch).some((k) => {
    const m = ANCHOR.exec(k);
    return m !== null && (m[1] === undefined || m[1] === "<");
  });

/** Applies a mutate.patchStrategicMerge overlay; `changes` collects the fields that changed. */
export function strategicMerge(target: unknown, patch: unknown, path: string, changes: string[]): unknown {
  if (isObj(patch)) {
    if (!conditionsHold(target, patch)) return target;
    const base: Obj = isObj(target) ? { ...target } : {};
    for (const [k, v] of Object.entries(patch)) {
      const m = ANCHOR.exec(k);
      const key = m?.[2] ?? k;
      const at = path ? `${path}.${key}` : key;
      if (m && (m[1] === undefined || m[1] === "<")) continue;
      if (m?.[1] === "+") {
        if (base[key] === undefined) {
          base[key] = clean(v);
          changes.push(`${at}: ${JSON.stringify(base[key])}`);
        }
        continue;
      }
      base[key] = strategicMerge(base[key], v, at, changes);
    }
    return base;
  }
  if (Array.isArray(patch)) {
    if (!Array.isArray(target)) {
      const next = clean(patch);
      changes.push(`${path}: ${JSON.stringify(next)}`);
      return next;
    }
    let list: unknown[] = [...target];
    for (const p of patch) {
      if (!isObj(p)) {
        if (!list.includes(p)) {
          list.push(p);
          changes.push(`${path}[+]: ${JSON.stringify(p)}`);
        }
        continue;
      }
      if (hasCondition(p)) {
        list = list.map((el, i) => strategicMerge(el, p, `${path}[${i}]`, changes));
        continue;
      }
      const i = list.findIndex((el) => isObj(el) && el["name"] !== undefined && el["name"] === p["name"]);
      if (i >= 0) list[i] = strategicMerge(list[i], p, `${path}[${i}]`, changes);
      else {
        list.push(clean(p));
        changes.push(`${path}[+]: ${JSON.stringify(clean(p))}`);
      }
    }
    return list;
  }
  if (target !== patch) changes.push(`${path}: ${JSON.stringify(patch)}`);
  return patch;
}
