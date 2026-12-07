import { parseAllDocuments, stringify } from "yaml";
import { celError, celEval } from "./cel";
import { glob, isObj, matchPattern, matchSelector, strategicMerge } from "./pattern";
import type {
  Action,
  EngineError,
  EngineInput,
  EngineOutput,
  GenItem,
  L,
  Obj,
  Outcome,
  PolicyInfo,
  ResourceResult,
  RuleResult,
  RuleStatus,
  RuleType,
  Score,
  Source,
} from "./types";

const l = (vi: string, en: string): L => ({ vi, en });
const same = (text: string): L => ({ vi: text, en: text });
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function dig(o: unknown, ...keys: string[]): unknown {
  let cur = o;
  for (const k of keys) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v !== "" ? v : fallback);

/** Kyverno's admission order: mutate, verifyImages, validate, then generate once admitted. */
export const STAGE_ORDER: RuleType[] = ["mutate", "verifyImages", "validate", "generate"];

const CLUSTER_SCOPED = new Set([
  "Namespace",
  "Node",
  "ClusterRole",
  "ClusterRoleBinding",
  "PersistentVolume",
  "StorageClass",
  "CustomResourceDefinition",
]);
const CONTROLLERS = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "ReplicationController"];
const PLURALS: Record<string, string> = { Ingress: "ingresses", NetworkPolicy: "networkpolicies", Endpoints: "endpoints" };

export function plural(kind: string): string {
  const known = PLURALS[kind];
  if (known) return known;
  const k = kind.toLowerCase();
  if (k.endsWith("s")) return `${k}es`;
  if (/[^aeiou]y$/.test(k)) return `${k.slice(0, -1)}ies`;
  return `${k}s`;
}

const labelsOf = (o: Obj): Record<string, string> => {
  const out: Record<string, string> = {};
  const raw = dig(o, "metadata", "labels");
  if (isObj(raw)) for (const [k, v] of Object.entries(raw)) out[k] = String(v);
  return out;
};
const kindOf = (o: Obj) => str(o["kind"]);
const nameOf = (o: Obj) => str(dig(o, "metadata", "name"));
const groupOf = (o: Obj) => {
  const v = str(o["apiVersion"], "v1");
  return v.includes("/") ? (v.split("/")[0] ?? "") : "";
};

/** A controller's pod template as a Pod, so Pod rules can be applied the way Kyverno autogen does. */
function podView(o: Obj): Obj | null {
  const kind = kindOf(o);
  const tpl = CONTROLLERS.includes(kind)
    ? dig(o, "spec", "template")
    : kind === "CronJob"
      ? dig(o, "spec", "jobTemplate", "spec", "template")
      : null;
  if (!isObj(tpl)) return null;
  const meta = isObj(tpl["metadata"]) ? tpl["metadata"] : {};
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { ...meta, name: nameOf(o), namespace: dig(o, "metadata", "namespace") },
    spec: tpl["spec"],
  };
}

function imagesOf(o: Obj): string[] {
  const pod = kindOf(o) === "Pod" ? o : podView(o);
  if (!pod) return [];
  return ["containers", "initContainers", "ephemeralContainers"].flatMap((key) =>
    list(dig(pod, "spec", key)).flatMap((c) => (isObj(c) && typeof c["image"] === "string" ? [c["image"]] : [])),
  );
}

interface Env {
  nsLabels: Record<string, Record<string, string>>;
  signed: string[];
}

interface RunOut {
  status: RuleStatus;
  message: L;
  changes?: string[];
  obj?: Obj;
  generated?: GenItem[];
}

interface Unit {
  policy: string;
  rule: string;
  type: RuleType;
  action: Action;
  /** Null when the rule does not apply to this resource. */
  run: (obj: Obj, ns: string, env: Env) => RunOut | null;
}

const nsLabelsFor = (o: Obj, ns: string, env: Env): Record<string, string> | null => {
  if (kindOf(o) === "Namespace") return { ...labelsOf(o), "kubernetes.io/metadata.name": nameOf(o) };
  if (ns === "") return null;
  return env.nsLabels[ns] ?? { "kubernetes.io/metadata.name": ns };
};

// ---------- kyverno.io ClusterPolicy / Policy ----------

function kindMatches(spec: string, kind: string): boolean {
  const seg = spec.split("/").find((s) => /^[A-Z*]/.test(s)) ?? spec;
  return glob(seg, kind);
}

function filterMatches(filter: unknown, o: Obj, ns: string, env: Env, forExclude: boolean): boolean {
  if (!isObj(filter)) return false;
  const r = filter["resources"];
  if (!isObj(r)) return !forExclude;
  const kinds = strings(r["kinds"]);
  if (kinds.length && !kinds.some((k) => kindMatches(k, kindOf(o)))) return false;
  const names = [...strings(r["names"]), ...(typeof r["name"] === "string" ? [r["name"]] : [])];
  if (names.length && !names.some((n) => glob(n, nameOf(o)))) return false;
  const where = kindOf(o) === "Namespace" ? nameOf(o) : ns;
  const namespaces = strings(r["namespaces"]);
  if (namespaces.length && !namespaces.some((n) => glob(n, where))) return false;
  const ops = strings(r["operations"]);
  if (ops.length && !ops.includes("CREATE")) return false;
  if (r["selector"] !== undefined && !matchSelector(r["selector"], labelsOf(o))) return false;
  if (r["namespaceSelector"] !== undefined) {
    const labels = nsLabelsFor(o, ns, env);
    if (!labels || !matchSelector(r["namespaceSelector"], labels)) return false;
  }
  const ann = r["annotations"];
  if (isObj(ann)) {
    const have = dig(o, "metadata", "annotations");
    for (const [k, v] of Object.entries(ann)) {
      const got = isObj(have) ? have[k] : undefined;
      if (got === undefined || !glob(String(v), String(got))) return false;
    }
  }
  return true;
}

function blockMatches(block: unknown, o: Obj, ns: string, env: Env, forExclude: boolean): boolean {
  if (!isObj(block)) return !forExclude;
  if (Array.isArray(block["any"])) return block["any"].some((f) => filterMatches(f, o, ns, env, forExclude));
  if (Array.isArray(block["all"])) return block["all"].every((f) => filterMatches(f, o, ns, env, forExclude));
  return filterMatches(block, o, ns, env, forExclude);
}

const ruleMatches = (rule: Obj, o: Obj, ns: string, env: Env) =>
  blockMatches(rule["match"], o, ns, env, false) &&
  !(rule["exclude"] !== undefined && blockMatches(rule["exclude"], o, ns, env, true));

const toAction = (v: unknown): Action => {
  const s = String(v).toLowerCase();
  return s === "enforce" ? "Enforce" : s === "warn" ? "Warn" : "Audit";
};

/** Secret payloads are never surfaced in result previews. */
const redactSecrets = (o: Obj): Obj => {
  if (kindOf(o) !== "Secret") return o;
  const copy = structuredClone(o);
  delete copy["data"];
  delete copy["stringData"];
  return copy;
};
const unsupported = (what: string): RunOut => ({
  status: "error",
  message: l(`Chưa mô phỏng được: ${what}.`, `Not simulated yet: ${what}.`),
});
const PASS = l("Đạt.", "Passed.");

function celChecks(
  validations: unknown[],
  variables: unknown[],
  ctx: Record<string, unknown>,
  fallback: string,
): RunOut {
  try {
    const vars: Obj = {};
    ctx["variables"] = vars;
    for (const v of variables) {
      if (isObj(v)) vars[str(v["name"])] = celEval(str(v["expression"]), ctx);
    }
    for (const v of validations) {
      if (!isObj(v)) continue;
      const expr = str(v["expression"]);
      if (celEval(expr, ctx) === true) continue;
      let message = str(v["message"], fallback || `failed expression: ${expr}`);
      if (typeof v["messageExpression"] === "string") message = String(celEval(v["messageExpression"], ctx));
      return { status: "fail", message: same(message) };
    }
    return { status: "pass", message: PASS };
  } catch (e) {
    return {
      status: "error",
      message: l(`Không đánh giá được biểu thức CEL: ${celError(e)}`, `Could not evaluate the CEL expression: ${celError(e)}`),
    };
  }
}

const celContext = (o: Obj, ns: string, env: Env): Record<string, unknown> => {
  const labels = nsLabelsFor(o, ns, env);
  return {
    object: o,
    oldObject: null,
    request: {
      operation: "CREATE",
      name: nameOf(o),
      namespace: ns,
      dryRun: false,
      kind: { group: groupOf(o), version: str(o["apiVersion"], "v1").split("/").pop(), kind: kindOf(o) },
      userInfo: { username: "studio-user", groups: ["system:authenticated"] },
    },
    namespaceObject: labels && kindOf(o) !== "Namespace" ? { metadata: { name: ns, labels } } : null,
  };
};

function unitsFromKyvernoV1(doc: Obj): Unit[] {
  const policy = nameOf(doc) || "policy";
  const spec = isObj(doc["spec"]) ? doc["spec"] : {};
  const home = kindOf(doc) === "Policy" ? str(dig(doc, "metadata", "namespace"), "default") : null;
  const autogen = dig(doc, "metadata", "annotations", "pod-policies.kyverno.io/autogen-controllers") !== "none";
  const units: Unit[] = [];

  for (const [i, raw] of list(spec["rules"]).entries()) {
    if (!isObj(raw)) continue;
    const rule = raw;
    const name = str(rule["name"], `rule-${i + 1}`);
    const target = (o: Obj, ns: string, env: Env, pods: boolean): Obj | null => {
      if (home !== null && (ns !== home || kindOf(o) === "Namespace")) return null;
      if (ruleMatches(rule, o, ns, env)) return o;
      const view = pods && autogen ? podView(o) : null;
      return view && ruleMatches(rule, view, ns, env) ? view : null;
    };
    const blocked = (): RunOut | null => {
      if (rule["preconditions"] !== undefined) return unsupported("preconditions");
      if (rule["context"] !== undefined) return unsupported("context");
      return null;
    };

    const validate = rule["validate"];
    if (isObj(validate)) {
      units.push({
        policy,
        rule: name,
        type: "validate",
        action: toAction(validate["failureAction"] ?? spec["validationFailureAction"]),
        run: (obj, ns, env) => {
          const o = target(obj, ns, env, true);
          if (!o) return null;
          const stop = blocked();
          if (stop) return stop;
          const message = str(validate["message"]);
          if (isObj(validate["cel"])) {
            const cel = validate["cel"];
            return celChecks(list(cel["expressions"]), list(cel["variables"]), celContext(o, ns, env), message);
          }
          const patterns =
            validate["pattern"] !== undefined
              ? [validate["pattern"]]
              : Array.isArray(validate["anyPattern"])
                ? validate["anyPattern"]
                : null;
          if (!patterns) {
            const kind = ["deny", "foreach", "podSecurity", "manifests", "assert"].find((k) => validate[k] !== undefined);
            return unsupported(`validate.${kind ?? "?"}`);
          }
          if (JSON.stringify(patterns).includes("{{")) return unsupported("{{ variables }}");
          let where: string | null = null;
          for (const p of patterns) {
            const r = matchPattern(o, p);
            if (r.ok) return { status: "pass", message: PASS };
            where ??= r.path;
          }
          const at = where ? ` (${where})` : "";
          return {
            status: "fail",
            message: message
              ? same(`${message}${at}`)
              : l(`Tài nguyên không khớp pattern${at}.`, `The resource does not match the pattern${at}.`),
          };
        },
      });
    }

    const mutate = rule["mutate"];
    if (isObj(mutate)) {
      units.push({
        policy,
        rule: name,
        type: "mutate",
        action: "Audit",
        run: (obj, ns, env) => {
          const o = target(obj, ns, env, false);
          if (!o) return null;
          const stop = blocked();
          if (stop) return stop;
          const patch = mutate["patchStrategicMerge"];
          if (patch === undefined) {
            const kind = ["patchesJson6902", "foreach", "targets"].find((k) => mutate[k] !== undefined);
            return unsupported(`mutate.${kind ?? "?"}`);
          }
          if (JSON.stringify(patch).includes("{{")) return unsupported("{{ variables }}");
          const changes: string[] = [];
          const next = strategicMerge(o, patch, "", changes);
          if (!changes.length || !isObj(next))
            return { status: "pass", message: l("Không cần sửa gì.", "Nothing to change.") };
          return {
            status: "mutated",
            message: l("Kyverno sửa tài nguyên trước khi lưu.", "Kyverno edits the resource before it is stored."),
            changes,
            obj: next,
          };
        },
      });
    }

    const generate = rule["generate"];
    if (isObj(generate)) {
      units.push({
        policy,
        rule: name,
        type: "generate",
        action: "Audit",
        run: (obj, ns, env) => {
          const o = target(obj, ns, env, false);
          if (!o) return null;
          const subst = (text: string) =>
            text
              .replace(/\{\{\s*request\.object\.metadata\.name\s*\}\}/g, nameOf(o))
              .replace(/\{\{\s*request\.(object\.metadata\.)?namespace\s*\}\}/g, ns);
          const item = { kind: str(generate["kind"], "Resource"), name: subst(str(generate["name"], name)) };
          const into = subst(str(generate["namespace"], ns));
          return {
            status: "generated",
            message: l(
              `Tạo ${item.kind} "${item.name}"${into ? ` trong namespace ${into}` : ""}.`,
              `Creates ${item.kind} "${item.name}"${into ? ` in namespace ${into}` : ""}.`,
            ),
            generated: [item],
          };
        },
      });
    }

    const verify = list(rule["verifyImages"]).filter(isObj);
    if (verify.length) {
      units.push({
        policy,
        rule: name,
        type: "verifyImages",
        action: toAction(verify[0]?.["failureAction"] ?? spec["validationFailureAction"]),
        run: (obj, ns, env) => {
          const o = target(obj, ns, env, true);
          if (!o) return null;
          const refs = verify.flatMap((v) => [
            ...strings(v["imageReferences"]),
            ...(typeof v["image"] === "string" ? [v["image"]] : []),
          ]);
          const checked = imagesOf(o).filter((img) => refs.some((r) => glob(r, img)));
          if (!checked.length) return null;
          const unsigned = checked.filter((img) => !env.signed.some((s) => glob(s, img)));
          if (!unsigned.length)
            return { status: "pass", message: l("Chữ ký image hợp lệ.", "Image signatures are valid.") };
          return {
            status: "fail",
            message: l(
              `Image không có chữ ký hợp lệ: ${unsigned.join(", ")}`,
              `No valid signature for: ${unsigned.join(", ")}`,
            ),
          };
        },
      });
    }
  }
  return units;
}

// ---------- CEL policies: ValidatingPolicy, NamespacedValidatingPolicy, ValidatingAdmissionPolicy ----------

function resourceRuleMatches(rule: unknown, o: Obj): boolean {
  if (!isObj(rule)) return false;
  const groups = strings(rule["apiGroups"]);
  if (groups.length && !groups.includes("*") && !groups.includes(groupOf(o))) return false;
  const resources = strings(rule["resources"]);
  const mine = plural(kindOf(o));
  if (resources.length && !resources.some((r) => r === "*" || r === "*/*" || r.split("/")[0] === mine)) return false;
  const ops = strings(rule["operations"]);
  if (ops.length && !ops.includes("*") && !ops.includes("CREATE")) return false;
  const names = strings(rule["resourceNames"]);
  return !names.length || names.includes(nameOf(o));
}

function constraintsMatch(mc: unknown, o: Obj, ns: string, env: Env): boolean {
  if (!isObj(mc)) return true;
  const rules = list(mc["resourceRules"]);
  if (rules.length && !rules.some((r) => resourceRuleMatches(r, o))) return false;
  if (list(mc["excludeResourceRules"]).some((r) => resourceRuleMatches(r, o))) return false;
  if (mc["namespaceSelector"] !== undefined) {
    const labels = nsLabelsFor(o, ns, env);
    if (labels && !matchSelector(mc["namespaceSelector"], labels)) return false;
  }
  return mc["objectSelector"] === undefined || matchSelector(mc["objectSelector"], labelsOf(o));
}

function unitFromCelPolicy(doc: Obj): Unit {
  const policy = nameOf(doc) || "policy";
  const spec = isObj(doc["spec"]) ? doc["spec"] : {};
  const actions = strings(spec["validationActions"]).map((a) => a.toLowerCase());
  const action: Action =
    !actions.length || actions.includes("deny") ? "Enforce" : actions.includes("audit") ? "Audit" : "Warn";
  const home = kindOf(doc).startsWith("Namespaced") ? str(dig(doc, "metadata", "namespace"), "default") : null;
  const autogen = strings(dig(spec, "autogen", "podControllers", "controllers"));
  return {
    policy,
    rule: policy,
    type: "validate",
    action,
    run: (obj, ns, env) => {
      if (home !== null && ns !== home) return null;
      let o: Obj | null = constraintsMatch(spec["matchConstraints"], obj, ns, env) ? obj : null;
      if (!o && autogen.includes(plural(kindOf(obj)))) {
        const view = podView(obj);
        if (view && constraintsMatch(spec["matchConstraints"], view, ns, env)) o = view;
      }
      if (!o) return null;
      const ctx = celContext(o, ns, env);
      try {
        for (const c of list(spec["matchConditions"])) {
          if (isObj(c) && celEval(str(c["expression"]), ctx) !== true) return null;
        }
      } catch (e) {
        return {
          status: "error",
          message: l(`matchConditions lỗi: ${celError(e)}`, `matchConditions failed: ${celError(e)}`),
        };
      }
      return celChecks(list(spec["validations"]), list(spec["variables"]), ctx, "");
    },
  };
}

// ---------- parsing ----------

function parseDocs(text: string, source: Source): { docs: Obj[]; errors: EngineError[] } {
  const docs: Obj[] = [];
  const errors: EngineError[] = [];
  for (const doc of parseAllDocuments(text)) {
    const first = doc.errors[0];
    if (first) {
      const line = first.linePos?.[0].line;
      errors.push({ source, message: same(first.message.split("\n")[0] ?? first.message), ...(line ? { line } : {}) });
      continue;
    }
    const js: unknown = doc.toJS();
    if (!isObj(js)) continue;
    if (kindOf(js) === "List") docs.push(...list(js["items"]).filter(isObj));
    else docs.push(js);
  }
  return { docs, errors };
}

const CEL_KINDS = ["ValidatingPolicy", "NamespacedValidatingPolicy", "ValidatingAdmissionPolicy"];

export function computeScore(resources: Pick<ResourceResult, "outcome">[]): Score {
  const count = (o: Outcome) => resources.filter((r) => r.outcome === o).length;
  const passed = count("passed");
  const blocked = count("blocked");
  const audited = count("audited");
  const warned = count("warned");
  const judged = passed + blocked + audited + warned;
  return {
    total: resources.length,
    inScope: judged + count("unknown"),
    passed,
    blocked,
    audited,
    warned,
    unknown: count("unknown"),
    value: judged ? Math.round((100 * passed) / judged) : null,
  };
}

/** Drops disabled policy documents (by "kind/name") from a multi-document policy buffer, keeping order. */
export function filterPolicyDocs(policy: string, disabled: ReadonlySet<string>): string {
  if (!disabled.size) return policy;
  const kept: string[] = [];
  for (const doc of parseAllDocuments(policy)) {
    const js: unknown = doc.toJS();
    const key = isObj(js) ? `${kindOf(js)}/${nameOf(js)}` : "";
    if (key && disabled.has(key)) continue;
    kept.push(doc.toString());
  }
  return kept.join("---\n");
}

function policyUnitsForDoc(doc: Obj): { units: Unit[]; info: PolicyInfo } | null {
  const kind = kindOf(doc);
  const api = str(doc["apiVersion"]);
  let mine: Unit[];
  if ((kind === "ClusterPolicy" || kind === "Policy") && api.startsWith("kyverno.io/")) mine = unitsFromKyvernoV1(doc);
  else if (CEL_KINDS.includes(kind)) mine = [unitFromCelPolicy(doc)];
  else return null;
  return {
    units: mine,
    info: {
      name: nameOf(doc) || "policy",
      kind,
      rules: mine.length,
      actions: [...new Set(mine.filter((u) => u.type === "validate" || u.type === "verifyImages").map((u) => u.action))],
      types: [...new Set(mine.map((u) => u.type))],
    },
  };
}

/** Lists every supported policy document in a multi-document policy buffer, preserving order. */
export function listPolicies(policyYaml: string): PolicyInfo[] {
  const parsed = parseDocs(policyYaml, "policy");
  if (parsed.errors.length) return [];
  const infos: PolicyInfo[] = [];
  for (const doc of parsed.docs) {
    const entry = policyUnitsForDoc(doc);
    if (entry) infos.push(entry.info);
  }
  return infos;
}

/** Applies every policy to every resource as if each resource were created now. */
export function runEngine(input: EngineInput): EngineOutput {
  const policy = parseDocs(input.policy, "policy");
  const resources = parseDocs(input.resources, "resources");
  const context = parseDocs(input.context, "context");
  const errors = [...policy.errors, ...resources.errors, ...context.errors];

  const warnings: L[] = [];
  const units: Unit[] = [];
  const infos: PolicyInfo[] = [];
  let unsupported = 0;
  for (const doc of policy.docs) {
    const entry = policyUnitsForDoc(doc);
    if (!entry) {
      unsupported += 1;
      warnings.push(
        l(
          `Chưa mô phỏng được loại "${kindOf(doc) || "?"}" (${nameOf(doc) || "không tên"}).`,
          `Kind "${kindOf(doc) || "?"}" (${nameOf(doc) || "unnamed"}) is not simulated yet.`,
        ),
      );
      continue;
    }
    units.push(...entry.units);
    infos.push(entry.info);
  }
  if (!errors.length && !infos.length)
    errors.push({
      source: "policy",
      message: l(
        "Không tìm thấy policy nào mô phỏng được. Hỗ trợ: ClusterPolicy, Policy, ValidatingPolicy, ValidatingAdmissionPolicy.",
        "No policy that can be simulated was found. Supported: ClusterPolicy, Policy, ValidatingPolicy, ValidatingAdmissionPolicy.",
      ),
    });

  const objects = resources.docs.filter((d) => kindOf(d) !== "" && nameOf(d) !== "");
  if (!resources.errors.length && !objects.length)
    errors.push({
      source: "resources",
      message: l("Chưa có tài nguyên nào để thử (cần kind và metadata.name).", "No resources to test (kind and metadata.name are required)."),
    });
  if (errors.length) return { ok: false, errors };

  const seen = new Map<string, number>();
  for (const o of objects) {
    const kind = kindOf(o);
    const ns = CLUSTER_SCOPED.has(kind) ? "" : str(dig(o, "metadata", "namespace"), "default");
    const key = `${kind}/${ns}/${nameOf(o)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, n] of seen) {
    if (n > 1)
      warnings.push(
        l(
          `Tài nguyên "${key}" xuất hiện ${n} lần trong input; kết quả được gộp theo định danh này.`,
          `Resource "${key}" appears ${n} times in the input; results are merged under this identity.`,
        ),
      );
  }

  const env: Env = { nsLabels: {}, signed: context.docs.flatMap((d) => strings(d["signedImages"])) };
  for (const o of objects) {
    if (kindOf(o) === "Namespace") env.nsLabels[nameOf(o)] = { ...labelsOf(o), "kubernetes.io/metadata.name": nameOf(o) };
  }

  const nodeNames = new Set(objects.filter((o) => kindOf(o) === "Node").map(nameOf));
  const out: ResourceResult[] = objects.map((original) => {
    const kind = kindOf(original);
    const ns = CLUSTER_SCOPED.has(kind) ? "" : str(dig(original, "metadata", "namespace"), "default");
    let current = original;
    const results: RuleResult[] = [];
    const generated: GenItem[] = [];
    let blocked = false;
    for (const stage of STAGE_ORDER) {
      for (const unit of units) {
        if (unit.type !== stage || (stage === "generate" && blocked)) continue;
        const r = unit.run(current, ns, env);
        if (!r) continue;
        results.push({
          policy: unit.policy,
          rule: unit.rule,
          type: unit.type,
          action: unit.action,
          status: r.status,
          message: r.message,
          changes: r.changes ?? [],
        });
        if (r.obj) current = r.obj;
        if (r.generated) generated.push(...r.generated);
        if (r.status === "fail" && unit.action === "Enforce") blocked = true;
      }
    }
    const failed = (a: Action) => results.some((r) => r.status === "fail" && r.action === a);
    const known = results.filter((r) => r.status !== "error");
    const knownOutcome: Outcome = blocked
      ? "blocked"
      : failed("Audit")
        ? "audited"
        : failed("Warn")
          ? "warned"
          : !known.length
            ? "unmatched"
            : "passed";
    const unevaluated = results.length - known.length;
    const outcome: Outcome = blocked
      ? "blocked"
      : failed("Audit")
        ? "audited"
        : failed("Warn")
          ? "warned"
          : !results.length
            ? "unmatched"
            : unevaluated > 0
              ? "unknown"
              : "passed";
    return {
      id: `${kind}/${ns}/${nameOf(original)}`,
      kind,
      name: nameOf(original),
      namespace: ns,
      outcome,
      knownOutcome,
      unevaluated,
      mutated: results.some((r) => r.status === "mutated"),
      generated,
      results,
      images: imagesOf(original),
      nodeName: kind === "Pod" ? str(dig(original, "spec", "nodeName")) : "",
      viaTemplate: kind !== "Pod" && podView(original) !== null,
      nodeMissing: kind === "Pod" && str(dig(original, "spec", "nodeName")) !== "" && !nodeNames.has(str(dig(original, "spec", "nodeName"))),
      labels: labelsOf(original),
      owners: list(dig(original, "metadata", "ownerReferences")).filter(isObj).map((owner) => ({ kind: str(owner["kind"]), name: str(owner["name"]) })),
      ...(results.some((r) => r.status === "mutated")
        ? { beforeYaml: stringify(redactSecrets(original)), afterYaml: stringify(redactSecrets(current)) }
        : {}),
    };
  });

  const unevaluatedRules = out.reduce((n, r) => n + r.unevaluated, 0);
  return {
    ok: true,
    evaluation: {
      resources: out,
      policies: infos,
      warnings,
      score: computeScore(out),
      complete: unsupported === 0 && unevaluatedRules === 0,
      unevaluatedRules,
    },
  };
}
