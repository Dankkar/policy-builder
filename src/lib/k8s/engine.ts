import { parseAllDocuments, type Document } from "yaml";
import type {
  K8sClusterState,
  K8sClusterStats,
  K8sEngineError,
  K8sEngineOutput,
  K8sEvent,
  K8sEventComponent,
  K8sFlowHop,
  K8sHttpQuery,
  K8sInput,
  K8sNodeState,
  K8sPodTrafficQuery,
  K8sRbacQuery,
  K8sRefCheck,
  K8sRelation,
  K8sSource,
  K8sTaint,
  K8sWorkloadItem,
  L,
  TrafficTrace,
} from "./types";

type Obj = Record<string, unknown>;

const l = (vi: string, en: string): L => ({ vi, en });

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v !== "" ? v : fallback);

function dig(o: unknown, ...keys: string[]): unknown {
  let cur = o;
  for (const k of keys) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

const CLUSTER_SCOPED = new Set([
  "Namespace",
  "Node",
  "ClusterRole",
  "ClusterRoleBinding",
  "PersistentVolume",
  "StorageClass",
]);

function labelsOf(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
  }
  return out;
}

function formatLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels);
  return entries.length ? entries.map(([k, v]) => `${k}=${v}`).join(", ") : "{}";
}

function kindOf(o: Obj): string {
  return str(o["kind"]);
}

function nameOf(o: Obj): string {
  return str(dig(o, "metadata", "name"));
}

function namespaceOf(o: Obj, kind: string): string {
  if (CLUSTER_SCOPED.has(kind)) return "";
  return str(dig(o, "metadata", "namespace"), "default");
}

function itemId(kind: string, namespace: string, name: string): string {
  return `${kind}:${namespace}:${name}`;
}

function matchesMap(selector: Record<string, string>, labels: Record<string, string>): boolean {
  for (const [k, v] of Object.entries(selector)) {
    if (labels[k] !== v) return false;
  }
  return true;
}

interface LabelRequirement {
  key: string;
  operator: string;
  values: string[];
}

interface LabelSelector {
  matchLabels: Record<string, string>;
  matchExpressions: LabelRequirement[];
}

function parseLabelSelector(raw: unknown): LabelSelector {
  if (!isObj(raw)) return { matchLabels: {}, matchExpressions: [] };
  const matchLabels = labelsOf(raw["matchLabels"]);
  const matchExpressions: LabelRequirement[] = [];
  for (const expr of list(raw["matchExpressions"])) {
    if (!isObj(expr)) continue;
    const key = str(expr["key"]);
    const operator = str(expr["operator"]);
    if (!key || !operator) continue;
    matchExpressions.push({ key, operator, values: strings(expr["values"]) });
  }
  return { matchLabels, matchExpressions };
}

function matchesLabelSelector(sel: LabelSelector, labels: Record<string, string>): boolean {
  if (!matchesMap(sel.matchLabels, labels)) return false;
  for (const expr of sel.matchExpressions) {
    const val = labels[expr.key];
    const has = val !== undefined;
    switch (expr.operator) {
      case "In":
        if (!has || !expr.values.includes(val)) return false;
        break;
      case "NotIn":
        if (has && expr.values.includes(val)) return false;
        break;
      case "Exists":
        if (!has) return false;
        break;
      case "DoesNotExist":
        if (has) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

// ---------- Quantity parsers ----------

/** Parses Kubernetes CPU quantities into millicores: `"250m"` -> 250, `"1"`/1 -> 1000, `"0.5"` -> 500. */
export function parseCpuMilli(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return 0;
    return Math.round(value * 1000);
  }
  if (typeof value !== "string") return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const match = /^(\d+(?:\.\d+)?)(n|u|m)?$/.exec(trimmed);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return 0;
  const unit = match[2];
  if (unit === "m") return Math.round(num);
  if (unit === "u") return Math.round(num / 1000);
  if (unit === "n") return Math.round(num / 1_000_000);
  return Math.round(num * 1000);
}

/** Parses Kubernetes memory quantities into MiB: `"256Mi"` -> 256, `"1Gi"` -> 1024, `"512M"` -> 512, `"1024Ki"` -> 1. */
export function parseMemMi(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value / (1024 * 1024));
  }
  if (typeof value !== "string") return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|K|k|M|G|T)?$/.exec(trimmed);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return 0;
  const unit = match[2];
  switch (unit) {
    case "Ki":
    case "K":
    case "k":
      return Math.round(num / 1024);
    case "Mi":
    case "M":
      return Math.round(num);
    case "Gi":
    case "G":
      return Math.round(num * 1024);
    case "Ti":
    case "T":
      return Math.round(num * 1024 * 1024);
    case undefined:
      return Math.round(num / (1024 * 1024));
    default:
      return 0;
  }
}

// ---------- Internal parsed policy / RBAC / Ingress metadata ----------

interface ParsedIngressRoute {
  ingressId: string;
  ingressName: string;
  namespace: string;
  host?: string;
  path: string;
  serviceName: string;
}

interface ParsedNetPolPeer {
  podSelector?: LabelSelector;
  namespaceSelector?: LabelSelector;
  ipBlock?: boolean;
}

interface ParsedNetPolRule {
  hasPeersField: boolean;
  peers: ParsedNetPolPeer[];
  ports: (number | string)[];
}

interface ParsedNetworkPolicy {
  id: string;
  name: string;
  namespace: string;
  podSelector: LabelSelector;
  policyTypes: Set<"Ingress" | "Egress">;
  hasIngressField: boolean;
  ingress: ParsedNetPolRule[];
  hasEgressField: boolean;
  egress: ParsedNetPolRule[];
}

interface ParsedRbacRule {
  apiGroups: string[];
  resources: string[];
  verbs: string[];
}

interface ParsedRole {
  id: string;
  kind: "Role" | "ClusterRole";
  name: string;
  namespace: string;
  rules: ParsedRbacRule[];
}

interface ParsedRoleBinding {
  id: string;
  kind: "RoleBinding" | "ClusterRoleBinding";
  name: string;
  namespace: string;
  roleRefKind: "Role" | "ClusterRole";
  roleRefName: string;
  subjects: { kind: string; name: string; namespace?: string }[];
}

interface ParsedClusterContext {
  nsLabels: Record<string, Record<string, string>>;
  ingressRoutes: ParsedIngressRoute[];
  networkPolicies: ParsedNetworkPolicy[];
  roles: ParsedRole[];
  roleBindings: ParsedRoleBinding[];
}

const CLUSTER_CONTEXT = new WeakMap<K8sClusterState, ParsedClusterContext>();

// ---------- YAML parsing ----------

function parseYamlDocs(text: string, source: K8sSource): { docs: Obj[]; errors: K8sEngineError[] } {
  const docs: Obj[] = [];
  const errors: K8sEngineError[] = [];
  let parsed: Document[];
  try {
    parsed = parseAllDocuments(text);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    errors.push({
      source,
      message: l(`Lỗi cú pháp YAML: ${raw}`, `YAML syntax error: ${raw}`),
    });
    return { docs, errors };
  }

  for (const doc of parsed) {
    const firstErr = doc.errors[0];
    if (firstErr) {
      const line = firstErr.linePos?.[0]?.line;
      const summary = firstErr.message.split("\n")[0] ?? firstErr.message;
      errors.push({
        source,
        message: l(`Lỗi cú pháp YAML: ${summary}`, `YAML syntax error: ${summary}`),
        ...(line !== undefined ? { line } : {}),
      });
      continue;
    }

    const js: unknown = doc.toJS();
    if (js === null || js === undefined) continue;
    if (!isObj(js)) {
      const line = doc.contents?.range ? lineAtOffset(text, doc.contents.range[0]) : undefined;
      errors.push({
        source,
        message: l(
          "Mỗi khối YAML phải là một object hợp lệ (có kind và metadata.name).",
          "Each YAML document must be a valid object (with kind and metadata.name).",
        ),
        ...(line !== undefined ? { line } : {}),
      });
      continue;
    }
    if (kindOf(js) === "List") {
      for (const entry of list(js["items"])) {
        if (isObj(entry)) docs.push(entry);
      }
    } else {
      docs.push(js);
    }
  }

  return { docs, errors };
}

function lineAtOffset(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

// ---------- Event builder ----------

function makeEventFactory() {
  let seq = 0;
  return (
    component: K8sEventComponent,
    type: "Normal" | "Warning",
    object: string,
    reason: string,
    message: L,
  ): K8sEvent => {
    seq += 1;
    const secs = String(seq).padStart(2, "0");
    return {
      id: `evt-${seq}`,
      timestamp: `00:00:${secs}`,
      component,
      type,
      object,
      reason,
      message,
    };
  };
}

// ---------- Pod spec extraction & scheduling helpers ----------

interface PodRefDecl {
  kind: "ConfigMap" | "Secret" | "PersistentVolumeClaim";
  name: string;
  optional: boolean;
}

interface Toleration {
  key?: string;
  operator?: string;
  value?: string;
  effect?: string;
}

function extractContainerImages(podSpec: Obj): string[] {
  const out: string[] = [];
  for (const key of ["initContainers", "containers"]) {
    for (const c of list(podSpec[key])) {
      if (isObj(c) && typeof c["image"] === "string" && c["image"] !== "") {
        out.push(c["image"]);
      }
    }
  }
  return out;
}

function extractPodRequests(podSpec: Obj): { cpuM: number; memMi: number } {
  let cpuSum = 0;
  let memSum = 0;
  for (const c of list(podSpec["containers"])) {
    if (!isObj(c)) continue;
    const req = dig(c, "resources", "requests");
    if (isObj(req)) {
      cpuSum += parseCpuMilli(req["cpu"]);
      memSum += parseMemMi(req["memory"]);
    }
  }
  return {
    cpuM: cpuSum > 0 ? cpuSum : 100,
    memMi: memSum > 0 ? memSum : 128,
  };
}

function extractPodRefs(podSpec: Obj): PodRefDecl[] {
  const byKey = new Map<string, PodRefDecl>();
  const addRef = (kind: PodRefDecl["kind"], name: string, optional: boolean) => {
    if (!name) return;
    const key = `${kind}:${name}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { kind, name, optional });
    } else if (!optional) {
      existing.optional = false;
    }
  };

  for (const cKey of ["initContainers", "containers"]) {
    for (const c of list(podSpec[cKey])) {
      if (!isObj(c)) continue;
      for (const ef of list(c["envFrom"])) {
        if (!isObj(ef)) continue;
        const cmRef = ef["configMapRef"];
        if (isObj(cmRef)) addRef("ConfigMap", str(cmRef["name"]), Boolean(cmRef["optional"]));
        const secRef = ef["secretRef"];
        if (isObj(secRef)) addRef("Secret", str(secRef["name"]), Boolean(secRef["optional"]));
      }
      for (const env of list(c["env"])) {
        if (!isObj(env)) continue;
        const vf = env["valueFrom"];
        if (!isObj(vf)) continue;
        const cmKey = vf["configMapKeyRef"];
        if (isObj(cmKey)) addRef("ConfigMap", str(cmKey["name"]), Boolean(cmKey["optional"]));
        const secKey = vf["secretKeyRef"];
        if (isObj(secKey)) addRef("Secret", str(secKey["name"]), Boolean(secKey["optional"]));
      }
    }
  }

  for (const v of list(podSpec["volumes"])) {
    if (!isObj(v)) continue;
    const cm = v["configMap"];
    if (isObj(cm)) addRef("ConfigMap", str(cm["name"]), Boolean(cm["optional"]));
    const sec = v["secret"];
    if (isObj(sec)) addRef("Secret", str(sec["secretName"], str(sec["name"])), Boolean(sec["optional"]));
    const pvc = v["persistentVolumeClaim"];
    if (isObj(pvc)) addRef("PersistentVolumeClaim", str(pvc["claimName"]), false);
  }

  return [...byKey.values()];
}

function extractTolerations(podSpec: Obj): Toleration[] {
  const out: Toleration[] = [];
  for (const raw of list(podSpec["tolerations"])) {
    if (!isObj(raw)) continue;
    const tol: Toleration = {};
    if (typeof raw["key"] === "string") tol.key = raw["key"];
    if (typeof raw["operator"] === "string") tol.operator = raw["operator"];
    if (typeof raw["value"] === "string") tol.value = raw["value"];
    if (typeof raw["effect"] === "string") tol.effect = raw["effect"];
    out.push(tol);
  }
  return out;
}

function toleratesTaint(tolerations: Toleration[], taint: K8sTaint): boolean {
  if (taint.effect !== "NoSchedule" && taint.effect !== "NoExecute") return true;
  return tolerations.some((tol) => {
    const effectMatches = !tol.effect || tol.effect === taint.effect;
    if (!effectMatches) return false;
    const op = tol.operator ?? "Equal";
    if (op === "Exists") {
      return !tol.key || tol.key === taint.key;
    }
    if (op === "Equal") {
      return tol.key === taint.key && (tol.value ?? "") === (taint.value ?? "");
    }
    return false;
  });
}

function findUntoleratedTaint(node: K8sNodeState, tolerations: Toleration[]): K8sTaint | null {
  for (const taint of node.taints) {
    if (!toleratesTaint(tolerations, taint)) return taint;
  }
  return null;
}

function formatTaint(taint: K8sTaint): string {
  return taint.value !== undefined ? `${taint.key}=${taint.value}:${taint.effect}` : `${taint.key}:${taint.effect}`;
}

function parseNetPolRules(rawRules: unknown, peerKey: "from" | "to"): ParsedNetPolRule[] {
  const out: ParsedNetPolRule[] = [];
  for (const raw of list(rawRules)) {
    if (!isObj(raw)) continue;
    const hasPeersField = raw[peerKey] !== undefined;
    const peers: ParsedNetPolPeer[] = [];
    for (const p of list(raw[peerKey])) {
      if (!isObj(p)) continue;
      const peer: ParsedNetPolPeer = {};
      if (isObj(p["podSelector"])) peer.podSelector = parseLabelSelector(p["podSelector"]);
      if (isObj(p["namespaceSelector"])) peer.namespaceSelector = parseLabelSelector(p["namespaceSelector"]);
      if (isObj(p["ipBlock"])) peer.ipBlock = true;
      peers.push(peer);
    }
    const ports: (number | string)[] = [];
    for (const pt of list(raw["ports"])) {
      if (!isObj(pt)) continue;
      const portVal = pt["port"];
      if (typeof portVal === "number" || typeof portVal === "string") ports.push(portVal);
    }
    out.push({ hasPeersField, peers, ports });
  }
  return out;
}

function buildNetPolSummary(np: ParsedNetworkPolicy): L {
  const target = Object.keys(np.podSelector.matchLabels).length
    ? formatLabels(np.podSelector.matchLabels)
    : "*";
  const isIngress = np.policyTypes.has("Ingress");
  const isEgress = np.policyTypes.has("Egress");

  if (isIngress) {
    if (np.ingress.length === 0) {
      return l(
        `Chặn mọi kết nối Ingress tới Pod khớp ${target}.`,
        `Denies all Ingress traffic to Pods matching ${target}.`,
      );
    }
    const sources: string[] = [];
    for (const r of np.ingress) {
      if (!r.hasPeersField) {
        sources.push("*");
        continue;
      }
      for (const peer of r.peers) {
        if (peer.podSelector) {
          const s = formatLabels(peer.podSelector.matchLabels);
          sources.push(s === "{}" ? "Pod cùng namespace" : s);
        } else if (peer.namespaceSelector) {
          sources.push(`ns:${formatLabels(peer.namespaceSelector.matchLabels)}`);
        } else if (peer.ipBlock) {
          sources.push("ipBlock");
        }
      }
    }
    const srcText = sources.length ? [...new Set(sources)].join(", ") : "*";
    return l(
      `Cho phép Ingress từ ${srcText} tới Pod khớp ${target}.`,
      `Allows Ingress from ${srcText} to Pods matching ${target}.`,
    );
  }

  if (isEgress) {
    if (np.egress.length === 0) {
      return l(
        `Chặn mọi kết nối Egress từ Pod khớp ${target}.`,
        `Denies all Egress traffic from Pods matching ${target}.`,
      );
    }
    return l(
      `Áp dụng ${np.egress.length} rule Egress cho Pod khớp ${target}.`,
      `Applies ${np.egress.length} Egress rule(s) to Pods matching ${target}.`,
    );
  }

  return l(`NetworkPolicy áp dụng cho Pod khớp ${target}.`, `NetworkPolicy targeting Pods matching ${target}.`);
}

// ---------- Main cluster simulation ----------

export function simulateCluster(input: K8sInput): K8sEngineOutput {
  const parsedNodes = parseYamlDocs(input.nodes, "nodes");
  const parsedManifests = parseYamlDocs(input.manifests, "manifests");
  const errors = [...parsedNodes.errors, ...parsedManifests.errors];
  if (errors.length > 0) return { ok: false, errors };

  const emit = makeEventFactory();
  const events: K8sEvent[] = [];
  const warnings: L[] = [];
  const relations: K8sRelation[] = [];
  const relationSeen = new Set<string>();
  const addRelation = (fromId: string, toId: string, type: K8sRelation["type"]) => {
    const key = `${fromId}|${toId}|${type}`;
    if (relationSeen.has(key)) return;
    relationSeen.add(key);
    relations.push({ fromId, toId, type });
  };

  // 1. Parse Nodes
  const nodes: K8sNodeState[] = [];
  const nodeDocs: Obj[] = [];
  const manifestDocs: Obj[] = [];

  for (const doc of parsedNodes.docs) {
    if (kindOf(doc) === "Node") nodeDocs.push(doc);
    else manifestDocs.push(doc);
  }
  for (const doc of parsedManifests.docs) {
    if (kindOf(doc) === "Node") nodeDocs.push(doc);
    else manifestDocs.push(doc);
  }

  for (const doc of nodeDocs) {
    const name = nameOf(doc);
    if (!name) continue;
    const allocCpuRaw =
      dig(doc, "status", "allocatable", "cpu") ??
      dig(doc, "status", "capacity", "cpu") ??
      dig(doc, "spec", "allocatable", "cpu");
    const allocMemRaw =
      dig(doc, "status", "allocatable", "memory") ??
      dig(doc, "status", "capacity", "memory") ??
      dig(doc, "spec", "allocatable", "memory");
    const cpuCapacityM = parseCpuMilli(allocCpuRaw) || 2000;
    const memCapacityMi = parseMemMi(allocMemRaw) || 2048;

    const taints: K8sTaint[] = [];
    for (const rawTaint of list(dig(doc, "spec", "taints"))) {
      if (!isObj(rawTaint)) continue;
      const key = str(rawTaint["key"]);
      if (!key) continue;
      const effect = str(rawTaint["effect"], "NoSchedule");
      const val = rawTaint["value"];
      const taint: K8sTaint = {
        key,
        effect,
        ...(val !== undefined && val !== null ? { value: String(val) } : {}),
      };
      taints.push(taint);
    }

    let ready = true;
    const specReady = dig(doc, "spec", "ready");
    if (specReady === false) ready = false;
    for (const cond of list(dig(doc, "status", "conditions"))) {
      if (isObj(cond) && cond["type"] === "Ready" && cond["status"] === "False") {
        ready = false;
      }
    }

    const unschedulable = Boolean(dig(doc, "spec", "unschedulable"));
    nodes.push({
      id: `node:${name}`,
      name,
      cpuCapacityM,
      memCapacityMi,
      cpuUsedM: 0,
      memUsedMi: 0,
      labels: labelsOf(dig(doc, "metadata", "labels")),
      taints,
      unschedulable,
      ready,
      pods: [],
    });

    if (unschedulable) {
      events.push(
        emit(
          "apiserver",
          "Normal",
          `Node/${name}`,
          "NodeCordoned",
          l(
            `Node ${name} đang ở trạng thái Cordoned (không nhận Pod mới).`,
            `Node ${name} is Cordoned (unschedulable for new Pods).`,
          ),
        ),
      );
    }
  }

  // 2. Parse cluster & workload resources
  const items: K8sWorkloadItem[] = [];
  const itemsById = new Map<string, K8sWorkloadItem>();
  const registerItem = (item: K8sWorkloadItem) => {
    items.push(item);
    itemsById.set(item.id, item);
  };

  const ctx: ParsedClusterContext = {
    nsLabels: { default: { "kubernetes.io/metadata.name": "default" } },
    ingressRoutes: [],
    networkPolicies: [],
    roles: [],
    roleBindings: [],
  };

  interface PodWorkEntry {
    item: K8sWorkloadItem;
    spec: Obj;
    deploymentId?: string;
    replicaSetId?: string;
  }

  const podEntries: PodWorkEntry[] = [];
  const serviceDocs: { item: K8sWorkloadItem; doc: Obj }[] = [];
  const ingressDocs: { item: K8sWorkloadItem; doc: Obj }[] = [];
  const netpolDocs: { item: K8sWorkloadItem; parsed: ParsedNetworkPolicy }[] = [];
  const bindingDocs: { item: K8sWorkloadItem; parsed: ParsedRoleBinding }[] = [];
  const deploymentIds: { deployId: string; rsId: string; replicas: number }[] = [];

  for (const doc of manifestDocs) {
    const kind = kindOf(doc);
    const name = nameOf(doc);
    if (!kind || !name) continue;
    const ns = namespaceOf(doc, kind);
    const labels = labelsOf(dig(doc, "metadata", "labels"));
    const id = itemId(kind, ns, name);

    switch (kind) {
      case "Namespace": {
        ctx.nsLabels[name] = { ...labels, "kubernetes.io/metadata.name": name };
        registerItem({
          id,
          kind,
          name,
          namespace: "",
          labels,
          status: "Active",
          images: [],
          owners: [],
        });
        break;
      }

      case "ConfigMap": {
        const data = dig(doc, "data");
        const keyCount = isObj(data) ? Object.keys(data).length : 0;
        registerItem({
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
          rulesSummary: l(`${keyCount} khóa cấu hình`, `${keyCount} config key(s)`),
        });
        break;
      }

      case "Secret": {
        const data = dig(doc, "data");
        const stringData = dig(doc, "stringData");
        const keys = new Set<string>([
          ...(isObj(data) ? Object.keys(data) : []),
          ...(isObj(stringData) ? Object.keys(stringData) : []),
        ]);
        const secretType = str(doc["type"], "Opaque");
        registerItem({
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
          rulesSummary: l(`${secretType} · ${keys.size} khóa`, `${secretType} · ${keys.size} key(s)`),
        });
        break;
      }

      case "PersistentVolumeClaim": {
        const scName = str(dig(doc, "spec", "storageClassName"));
        const storageReq = dig(doc, "spec", "resources", "requests", "storage");
        const hasStorage =
          (typeof storageReq === "string" && storageReq.trim() !== "") ||
          (typeof storageReq === "number" && storageReq > 0);
        const badClass = scName === "missing" || scName === "invalid";
        const bound = hasStorage && !badClass;
        const item: K8sWorkloadItem = {
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: bound ? "Bound" : "Unbound",
          images: [],
          owners: [],
          ...(bound
            ? {
                reason: "Bound",
                detail: l(
                  `Đã gắn volume (${String(storageReq)}${scName ? `, StorageClass: ${scName}` : ""}).`,
                  `Volume bound (${String(storageReq)}${scName ? `, StorageClass: ${scName}` : ""}).`,
                ),
              }
            : {
                reason: "ProvisioningFailed",
                detail: badClass
                  ? l(
                      `StorageClass "${scName}" không tồn tại nên PVC ở trạng thái Unbound.`,
                      `StorageClass "${scName}" does not exist, leaving PVC Unbound.`,
                    )
                  : l(
                      "Thiếu spec.resources.requests.storage nên PVC chưa gắn được volume.",
                      "Missing spec.resources.requests.storage; PVC remains Unbound.",
                    ),
              }),
        };
        registerItem(item);
        if (!bound) {
          events.push(
            emit(
              "controller",
              "Warning",
              `PVC/${name}`,
              "ProvisioningFailed",
              item.detail ?? l("PVC chưa gắn được volume.", "PVC could not be bound."),
            ),
          );
        }
        break;
      }

      case "Deployment": {
        const rawReplicas = dig(doc, "spec", "replicas");
        const parsedReplicas = typeof rawReplicas === "number" && Number.isFinite(rawReplicas) ? Math.floor(rawReplicas) : 1;
        const replicas = Math.max(0, Math.min(12, parsedReplicas));
        const tplMeta = dig(doc, "spec", "template", "metadata");
        const tplLabels = labelsOf(isObj(tplMeta) ? tplMeta["labels"] : undefined);
        const tplSpecRaw = dig(doc, "spec", "template", "spec");
        const tplSpec: Obj = isObj(tplSpecRaw) ? tplSpecRaw : {};
        const deploySelector = labelsOf(dig(doc, "spec", "selector", "matchLabels"));
        const images = extractContainerImages(tplSpec);

        const deployItem: K8sWorkloadItem = {
          id,
          kind: "Deployment",
          name,
          namespace: ns,
          labels,
          status: replicas === 0 ? "Healthy" : "Pending",
          replicas,
          readyReplicas: 0,
          images,
          owners: [],
          ...(Object.keys(deploySelector).length ? { selector: deploySelector } : {}),
        };
        registerItem(deployItem);

        const rsName = `${name}-rs`;
        const rsId = itemId("ReplicaSet", ns, rsName);
        const rsItem: K8sWorkloadItem = {
          id: rsId,
          kind: "ReplicaSet",
          name: rsName,
          namespace: ns,
          labels: Object.keys(tplLabels).length ? tplLabels : labels,
          status: replicas === 0 ? "Healthy" : "Pending",
          replicas,
          readyReplicas: 0,
          images,
          owners: [{ kind: "Deployment", name }],
          generatedFromYaml: true,
          sourceKind: "Deployment",
          sourceName: name,
          ...(Object.keys(deploySelector).length ? { selector: deploySelector } : {}),
        };
        registerItem(rsItem);
        addRelation(id, rsId, "owner");
        deploymentIds.push({ deployId: id, rsId, replicas });

        events.push(
          emit(
            "controller",
            "Normal",
            `Deployment/${name}`,
            "ScalingReplicaSet",
            l(
              `Controller Manager điều chỉnh ReplicaSet ${rsName} thành ${replicas} bản sao.`,
              `Controller Manager scaled ReplicaSet ${rsName} to ${replicas} replica(s).`,
            ),
          ),
        );

        const req = extractPodRequests(tplSpec);
        const saName = str(tplSpec["serviceAccountName"], str(tplSpec["serviceAccount"], "default"));

        for (let i = 1; i <= replicas; i++) {
          const podName = `${name}-pod-${i}`;
          const podId = itemId("Pod", ns, podName);
          const podItem: K8sWorkloadItem = {
            id: podId,
            kind: "Pod",
            name: podName,
            namespace: ns,
            labels: { ...tplLabels },
            status: "Pending",
            phase: "Pending",
            images,
            cpuRequestM: req.cpuM,
            memRequestMi: req.memMi,
            serviceAccountName: saName,
            owners: [
              { kind: "ReplicaSet", name: rsName },
              { kind: "Deployment", name },
            ],
            generatedFromYaml: true,
            sourceKind: "Deployment",
            sourceName: name,
          };
          registerItem(podItem);
          addRelation(rsId, podId, "owner");
          podEntries.push({ item: podItem, spec: tplSpec, deploymentId: id, replicaSetId: rsId });
        }
        break;
      }

      case "Pod": {
        const podSpecRaw = doc["spec"];
        const podSpec: Obj = isObj(podSpecRaw) ? podSpecRaw : {};
        const req = extractPodRequests(podSpec);
        const images = extractContainerImages(podSpec);
        const saName = str(podSpec["serviceAccountName"], str(podSpec["serviceAccount"], "default"));
        const owners: { kind: string; name: string }[] = [];
        for (const oref of list(dig(doc, "metadata", "ownerReferences"))) {
          if (isObj(oref) && typeof oref["kind"] === "string" && typeof oref["name"] === "string") {
            owners.push({ kind: oref["kind"], name: oref["name"] });
          }
        }
        const podItem: K8sWorkloadItem = {
          id,
          kind: "Pod",
          name,
          namespace: ns,
          labels,
          status: "Pending",
          phase: "Pending",
          images,
          cpuRequestM: req.cpuM,
          memRequestMi: req.memMi,
          serviceAccountName: saName,
          owners,
        };
        registerItem(podItem);
        podEntries.push({ item: podItem, spec: podSpec });
        break;
      }

      case "Service": {
        const selector = labelsOf(dig(doc, "spec", "selector"));
        const ports: { port: number; targetPort?: number | string }[] = [];
        for (const p of list(dig(doc, "spec", "ports"))) {
          if (!isObj(p)) continue;
          const portNum = typeof p["port"] === "number" ? p["port"] : Number(p["port"]);
          if (!Number.isFinite(portNum)) continue;
          const tp = p["targetPort"];
          ports.push({
            port: portNum,
            ...(typeof tp === "number" || typeof tp === "string" ? { targetPort: tp } : {}),
          });
        }
        const svcItem: K8sWorkloadItem = {
          id,
          kind: "Service",
          name,
          namespace: ns,
          labels,
          status: "Pending",
          images: [],
          owners: [],
          endpoints: [],
          ...(Object.keys(selector).length ? { selector } : {}),
          ...(ports.length ? { ports } : {}),
        };
        registerItem(svcItem);
        serviceDocs.push({ item: svcItem, doc });
        break;
      }

      case "Ingress": {
        const ingItem: K8sWorkloadItem = {
          id,
          kind: "Ingress",
          name,
          namespace: ns,
          labels,
          status: "Pending",
          images: [],
          owners: [],
        };
        registerItem(ingItem);
        ingressDocs.push({ item: ingItem, doc });
        break;
      }

      case "NetworkPolicy": {
        const podSelector = parseLabelSelector(dig(doc, "spec", "podSelector"));
        const rawTypes = strings(dig(doc, "spec", "policyTypes"));
        const hasIngressField = dig(doc, "spec", "ingress") !== undefined;
        const hasEgressField = dig(doc, "spec", "egress") !== undefined;
        const policyTypes = new Set<"Ingress" | "Egress">();
        for (const t of rawTypes) {
          if (t === "Ingress" || t === "Egress") policyTypes.add(t);
        }
        if (policyTypes.size === 0) {
          policyTypes.add("Ingress");
          if (hasEgressField) policyTypes.add("Egress");
        }
        const ingress = parseNetPolRules(dig(doc, "spec", "ingress"), "from");
        const egress = parseNetPolRules(dig(doc, "spec", "egress"), "to");
        const parsed: ParsedNetworkPolicy = {
          id,
          name,
          namespace: ns,
          podSelector,
          policyTypes,
          hasIngressField,
          ingress,
          hasEgressField,
          egress,
        };
        ctx.networkPolicies.push(parsed);
        const npItem: K8sWorkloadItem = {
          id,
          kind: "NetworkPolicy",
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
          rulesSummary: buildNetPolSummary(parsed),
          ...(Object.keys(podSelector.matchLabels).length ? { selector: podSelector.matchLabels } : {}),
        };
        registerItem(npItem);
        netpolDocs.push({ item: npItem, parsed });
        break;
      }

      case "ServiceAccount": {
        registerItem({
          id,
          kind: "ServiceAccount",
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
        });
        break;
      }

      case "Role":
      case "ClusterRole": {
        const rules: ParsedRbacRule[] = [];
        for (const r of list(doc["rules"])) {
          if (!isObj(r)) continue;
          rules.push({
            apiGroups: strings(r["apiGroups"]),
            resources: strings(r["resources"]),
            verbs: strings(r["verbs"]),
          });
        }
        ctx.roles.push({ id, kind, name, namespace: ns, rules });
        const verbs = [...new Set(rules.flatMap((r) => r.verbs))].join(", ") || "—";
        const resources = [...new Set(rules.flatMap((r) => r.resources))].join(", ") || "—";
        registerItem({
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
          rulesSummary: l(`Quyền [${verbs}] trên [${resources}]`, `Allows [${verbs}] on [${resources}]`),
        });
        break;
      }

      case "RoleBinding":
      case "ClusterRoleBinding": {
        const roleRefKind = str(dig(doc, "roleRef", "kind")) === "ClusterRole" ? "ClusterRole" : "Role";
        const roleRefName = str(dig(doc, "roleRef", "name"));
        const subjects: { kind: string; name: string; namespace?: string }[] = [];
        for (const sub of list(doc["subjects"])) {
          if (!isObj(sub)) continue;
          const subKind = str(sub["kind"]);
          const subName = str(sub["name"]);
          if (!subKind || !subName) continue;
          const subNs = str(sub["namespace"]);
          subjects.push({
            kind: subKind,
            name: subName,
            ...(subNs ? { namespace: subNs } : {}),
          });
        }
        const parsed: ParsedRoleBinding = {
          id,
          kind,
          name,
          namespace: ns,
          roleRefKind,
          roleRefName,
          subjects,
        };
        ctx.roleBindings.push(parsed);
        const subjectList = subjects.map((s) => `${s.kind}/${s.name}`).join(", ") || "—";
        const rbItem: K8sWorkloadItem = {
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
          rulesSummary: l(
            `Gán ${roleRefKind}/${roleRefName} cho ${subjectList}`,
            `Binds ${roleRefKind}/${roleRefName} to ${subjectList}`,
          ),
        };
        registerItem(rbItem);
        bindingDocs.push({ item: rbItem, parsed });
        break;
      }

      default: {
        registerItem({
          id,
          kind,
          name,
          namespace: ns,
          labels,
          status: "Active",
          images: [],
          owners: [],
        });
        warnings.push(
          l(
            `Tài nguyên ${kind}/${name} hiển thị ở trạng thái Active nhưng chưa mô phỏng hành vi riêng.`,
            `Resource ${kind}/${name} is shown as Active without specialized simulation.`,
          ),
        );
        break;
      }
    }
  }

  // 3. Check Pod ConfigMap / Secret / PVC references and schedule remaining Pods
  for (const entry of podEntries) {
    const { item: pod, spec } = entry;
    const refDecls = extractPodRefs(spec);
    const refs: K8sRefCheck[] = [];
    const missingConfigRefs: PodRefDecl[] = [];
    const badPvcRefs: { name: string; unbound: boolean }[] = [];

    for (const ref of refDecls) {
      const targetId = itemId(ref.kind, pod.namespace, ref.name);
      const target = itemsById.get(targetId);
      if (ref.kind === "PersistentVolumeClaim") {
        const resolved = Boolean(target && target.status === "Bound");
        refs.push({ kind: ref.kind, name: ref.name, resolved });
        if (resolved && target) {
          addRelation(pod.id, target.id, "mount");
        } else {
          badPvcRefs.push({ name: ref.name, unbound: Boolean(target) });
        }
      } else {
        const resolved = Boolean(target);
        refs.push({ kind: ref.kind, name: ref.name, resolved });
        if (resolved && target) {
          addRelation(pod.id, target.id, "mount");
        } else if (!ref.optional) {
          missingConfigRefs.push(ref);
        }
      }
    }

    if (refs.length > 0) pod.refs = refs;

    if (missingConfigRefs.length > 0) {
      const missingText = missingConfigRefs.map((r) => `${r.kind}/${r.name}`).join(", ");
      pod.phase = "ConfigError";
      pod.status = "Error";
      pod.reason = "CreateContainerConfigError";
      pod.detail = l(
        `Thiếu ${missingText} trong namespace ${pod.namespace}; Kubelet không khởi chạy được container.`,
        `Missing ${missingText} in namespace ${pod.namespace}; Kubelet cannot start container.`,
      );
      events.push(emit("kubelet", "Warning", `Pod/${pod.name}`, "CreateContainerConfigError", pod.detail));
      continue;
    }

    if (badPvcRefs.length > 0) {
      const pvcDesc = badPvcRefs
        .map((p) => (p.unbound ? `${p.name} (Unbound)` : `${p.name} (chưa khai báo)`))
        .join(", ");
      const pvcDescEn = badPvcRefs
        .map((p) => (p.unbound ? `${p.name} (Unbound)` : `${p.name} (missing)`))
        .join(", ");
      pod.phase = "Pending";
      pod.status = "Pending";
      pod.reason = "UnboundPersistentVolumeClaim";
      pod.detail = l(
        `PVC chưa sẵn sàng: ${pvcDesc}. Pod chờ PVC chuyển sang Bound.`,
        `PVC not ready: ${pvcDescEn}. Pod waits until PVC is Bound.`,
      );
      events.push(emit("scheduler", "Warning", `Pod/${pod.name}`, "UnboundPersistentVolumeClaim", pod.detail));
      continue;
    }

    // Schedule Pod onto least-allocated eligible Node
    const cpuReq = pod.cpuRequestM ?? 100;
    const memReq = pod.memRequestMi ?? 128;
    const nodeSelector = labelsOf(spec["nodeSelector"]);
    const tolerations = extractTolerations(spec);

    let notReadyCount = 0;
    let cordonedCount = 0;
    let selectorMismatchCount = 0;
    let taintMismatchCount = 0;
    let cpuShortCount = 0;
    let memShortCount = 0;
    const untoleratedTaints: string[] = [];

    const eligible: K8sNodeState[] = [];

    for (const node of nodes) {
      if (!node.ready) {
        notReadyCount++;
        continue;
      }
      if (node.unschedulable) {
        cordonedCount++;
        continue;
      }
      if (Object.keys(nodeSelector).length > 0 && !matchesMap(nodeSelector, node.labels)) {
        selectorMismatchCount++;
        continue;
      }
      const blockingTaint = findUntoleratedTaint(node, tolerations);
      if (blockingTaint) {
        taintMismatchCount++;
        untoleratedTaints.push(formatTaint(blockingTaint));
        continue;
      }
      const lacksCpu = node.cpuUsedM + cpuReq > node.cpuCapacityM;
      const lacksMem = node.memUsedMi + memReq > node.memCapacityMi;
      if (lacksCpu || lacksMem) {
        if (lacksCpu) cpuShortCount++;
        if (lacksMem) memShortCount++;
        continue;
      }
      eligible.push(node);
    }

    if (eligible.length === 0) {
      pod.phase = "Pending";
      pod.status = "Pending";
      pod.reason = "FailedScheduling";

      if (nodes.length === 0) {
        pod.detail = l(
          "Cluster chưa có Node nào sẵn sàng để lập lịch Pod.",
          "No Nodes exist in the cluster to schedule this Pod.",
        );
      } else {
        const viReasons: string[] = [];
        const enReasons: string[] = [];
        if (notReadyCount > 0) {
          viReasons.push(`${notReadyCount} Node chưa Ready`);
          enReasons.push(`${notReadyCount} Node not Ready`);
        }
        if (cordonedCount > 0) {
          viReasons.push(`${cordonedCount} Node đang Cordoned`);
          enReasons.push(`${cordonedCount} Node Cordoned (unschedulable)`);
        }
        if (selectorMismatchCount > 0) {
          viReasons.push(`${selectorMismatchCount} Node không khớp nodeSelector (${formatLabels(nodeSelector)})`);
          enReasons.push(`${selectorMismatchCount} Node did not match nodeSelector (${formatLabels(nodeSelector)})`);
        }
        if (taintMismatchCount > 0) {
          const tList = [...new Set(untoleratedTaints)].join(", ");
          viReasons.push(`${taintMismatchCount} Node có taint chưa có toleration khớp (${tList})`);
          enReasons.push(`${taintMismatchCount} Node had untolerated taint (${tList})`);
        }
        if (cpuShortCount > 0) {
          viReasons.push(`${cpuShortCount} Node không đủ CPU (cần ${cpuReq}m)`);
          enReasons.push(`${cpuShortCount} Node had insufficient CPU (needs ${cpuReq}m)`);
        }
        if (memShortCount > 0) {
          viReasons.push(`${memShortCount} Node không đủ RAM (cần ${memReq}Mi)`);
          enReasons.push(`${memShortCount} Node had insufficient memory (needs ${memReq}Mi)`);
        }
        pod.detail = l(
          `0/${nodes.length} Node phù hợp: ${viReasons.join("; ")}.`,
          `0/${nodes.length} Nodes available: ${enReasons.join("; ")}.`,
        );
      }
      events.push(emit("scheduler", "Warning", `Pod/${pod.name}`, "FailedScheduling", pod.detail));
      continue;
    }

    // Pick least-allocated node: lowest (cpuUsed/cpuCap + memUsed/memCap)
    let bestNode = eligible[0];
    let bestScore = Infinity;
    for (const node of eligible) {
      const score = node.cpuUsedM / Math.max(node.cpuCapacityM, 1) + node.memUsedMi / Math.max(node.memCapacityMi, 1);
      if (score < bestScore) {
        bestScore = score;
        bestNode = node;
      }
    }

    if (bestNode) {
      pod.nodeName = bestNode.name;
      bestNode.cpuUsedM += cpuReq;
      bestNode.memUsedMi += memReq;
      bestNode.pods.push(pod.id);
      pod.phase = "Running";
      pod.status = "Healthy";
      pod.reason = "Started";
      pod.detail = l(
        `Đang chạy trên Node ${bestNode.name} (${cpuReq}m CPU, ${memReq}Mi RAM).`,
        `Running on Node ${bestNode.name} (${cpuReq}m CPU, ${memReq}Mi RAM).`,
      );
      events.push(
        emit(
          "scheduler",
          "Normal",
          `Pod/${pod.name}`,
          "Scheduled",
          l(
            `Scheduler gán Pod ${pod.name} vào Node ${bestNode.name}.`,
            `Scheduler assigned Pod ${pod.name} to Node ${bestNode.name}.`,
          ),
        ),
      );
      events.push(
        emit(
          "kubelet",
          "Normal",
          `Pod/${pod.name}`,
          "Started",
          l(
            `Kubelet trên ${bestNode.name} đã khởi chạy container cho Pod ${pod.name}.`,
            `Kubelet on ${bestNode.name} started container(s) for Pod ${pod.name}.`,
          ),
        ),
      );
    }
  }

  // 4. Update Deployment & ReplicaSet status and readyReplicas
  for (const { deployId, rsId, replicas } of deploymentIds) {
    const childPods = podEntries.filter((e) => e.deploymentId === deployId).map((e) => e.item);
    const readyCount = childPods.filter((p) => p.phase === "Running").length;
    const errCount = childPods.filter((p) => p.status === "Error" || p.phase === "ConfigError").length;

    const status =
      replicas === 0 || readyCount === replicas ? "Healthy" : errCount > 0 ? "Error" : "Pending";
    const reason =
      replicas === 0 || readyCount === replicas
        ? "Available"
        : errCount > 0
          ? "PodConfigError"
          : "ReplicasNotReady";
    const detail = l(
      `${readyCount}/${replicas} Pod đang ở trạng thái Running.`,
      `${readyCount}/${replicas} Pod(s) Running.`,
    );

    const deploy = itemsById.get(deployId);
    if (deploy) {
      deploy.readyReplicas = readyCount;
      deploy.status = status;
      deploy.reason = reason;
      deploy.detail = detail;
    }
    const rs = itemsById.get(rsId);
    if (rs) {
      rs.readyReplicas = readyCount;
      rs.status = status;
      rs.reason = reason;
      rs.detail = detail;
    }
  }

  // 5. Resolve Services -> Running Pod endpoints
  const allPods = podEntries.map((e) => e.item);
  for (const { item: svc } of serviceDocs) {
    const sel = svc.selector;
    const matchedPods =
      sel && Object.keys(sel).length > 0
        ? allPods.filter((p) => p.namespace === svc.namespace && p.phase === "Running" && matchesMap(sel, p.labels))
        : [];
    svc.endpoints = matchedPods.map((p) => p.id);
    for (const pod of matchedPods) {
      addRelation(svc.id, pod.id, "selector");
    }
    if (matchedPods.length > 0) {
      svc.status = "Healthy";
      svc.reason = "EndpointsReady";
      svc.detail = l(
        `Định tuyến tới ${matchedPods.length} Endpoints (${matchedPods.map((p) => p.name).join(", ")}).`,
        `Routing to ${matchedPods.length} Endpoint(s) (${matchedPods.map((p) => p.name).join(", ")}).`,
      );
      events.push(
        emit(
          "kube-proxy",
          "Normal",
          `Service/${svc.name}`,
          "EndpointsUpdated",
          l(
            `Service ${svc.name} cập nhật ${matchedPods.length} Endpoints khớp selector ${formatLabels(sel ?? {})}.`,
            `Service ${svc.name} updated ${matchedPods.length} Endpoint(s) matching selector ${formatLabels(sel ?? {})}.`,
          ),
        ),
      );
    } else {
      svc.status = "Pending";
      svc.reason = "NoEndpoints";
      const selStr = sel ? formatLabels(sel) : "(trống)";
      const selStrEn = sel ? formatLabels(sel) : "(empty)";
      svc.detail = l(
        `Selector ${selStr} không khớp Pod Running nào trong namespace ${svc.namespace} (0 Endpoints).`,
        `Selector ${selStrEn} matched 0 Running Pods in namespace ${svc.namespace} (0 Endpoints).`,
      );
      events.push(emit("kube-proxy", "Warning", `Service/${svc.name}`, "NoEndpoints", svc.detail));
    }
  }

  // 6. Resolve Ingress -> Service
  for (const { item: ing, doc } of ingressDocs) {
    let firstHost: string | undefined;
    let firstPath: string | undefined;
    let firstService: string | undefined;
    let foundAnyBackend = false;
    let healthyBackend = false;

    for (const rule of list(dig(doc, "spec", "rules"))) {
      if (!isObj(rule)) continue;
      const host = str(rule["host"]);
      if (host && !firstHost) firstHost = host;
      for (const pathEntry of list(dig(rule, "http", "paths"))) {
        if (!isObj(pathEntry)) continue;
        const path = str(pathEntry["path"], "/");
        const serviceName = str(
          dig(pathEntry, "backend", "service", "name"),
          str(dig(pathEntry, "backend", "serviceName")),
        );
        if (!firstPath) firstPath = path;
        if (!serviceName) continue;
        if (!firstService) firstService = serviceName;

        ctx.ingressRoutes.push({
          ingressId: ing.id,
          ingressName: ing.name,
          namespace: ing.namespace,
          ...(host ? { host } : {}),
          path,
          serviceName,
        });

        const svcItem = itemsById.get(itemId("Service", ing.namespace, serviceName));
        if (svcItem) {
          foundAnyBackend = true;
          addRelation(ing.id, svcItem.id, "ingress");
          if ((svcItem.endpoints?.length ?? 0) > 0) healthyBackend = true;
        }
      }
    }

    if (firstHost) ing.host = firstHost;
    if (firstPath) ing.path = firstPath;
    if (firstService) ing.backendService = firstService;

    if (healthyBackend) {
      ing.status = "Healthy";
      ing.reason = "Routed";
      ing.detail = l(
        `Chuyển lưu lượng ${firstHost ?? "*"}${firstPath ?? "/"} tới Service ${firstService ?? "?"}.`,
        `Routes ${firstHost ?? "*"}${firstPath ?? "/"} to Service ${firstService ?? "?"}.`,
      );
    } else if (foundAnyBackend) {
      ing.status = "Pending";
      ing.reason = "BackendNoEndpoints";
      ing.detail = l(
        `Service đích ${firstService ?? "?"} hiện có 0 Endpoints.`,
        `Backend Service ${firstService ?? "?"} currently has 0 Endpoints.`,
      );
    } else {
      ing.status = "Error";
      ing.reason = "BackendServiceNotFound";
      ing.detail = l(
        `Không tìm thấy Service đích "${firstService ?? "?"}" trong namespace ${ing.namespace}.`,
        `Backend Service "${firstService ?? "?"}" not found in namespace ${ing.namespace}.`,
      );
    }
  }

  // 7. Resolve NetworkPolicy relations to targeted Pods
  for (const { item: npItem, parsed } of netpolDocs) {
    const targets = allPods.filter(
      (p) => p.namespace === parsed.namespace && matchesLabelSelector(parsed.podSelector, p.labels),
    );
    const blocksIngress = parsed.policyTypes.has("Ingress") && parsed.ingress.length === 0;
    const blocksEgressOnly = !parsed.policyTypes.has("Ingress") && parsed.policyTypes.has("Egress") && parsed.egress.length === 0;
    const relType: K8sRelation["type"] = blocksIngress || blocksEgressOnly ? "netpol-block" : "netpol-allow";
    for (const pod of targets) {
      addRelation(npItem.id, pod.id, relType);
    }
    npItem.detail = l(
      `Áp dụng cho ${targets.length} Pod trong namespace ${parsed.namespace}.`,
      `Targets ${targets.length} Pod(s) in namespace ${parsed.namespace}.`,
    );
  }

  // 8. Resolve RoleBinding / ClusterRoleBinding relations
  for (const { item: rbItem, parsed } of bindingDocs) {
    const roleNs = parsed.roleRefKind === "ClusterRole" ? "" : parsed.namespace;
    const roleItem = itemsById.get(itemId(parsed.roleRefKind, roleNs, parsed.roleRefName));
    if (roleItem) {
      addRelation(rbItem.id, roleItem.id, "rbac");
    } else {
      rbItem.status = "Pending";
      rbItem.reason = "RoleNotFound";
      rbItem.detail = l(
        `Không tìm thấy ${parsed.roleRefKind}/${parsed.roleRefName}.`,
        `${parsed.roleRefKind}/${parsed.roleRefName} not found.`,
      );
    }

    for (const sub of parsed.subjects) {
      if (sub.kind !== "ServiceAccount") continue;
      const subNs = sub.namespace ?? (parsed.namespace || "default");
      const saItem = itemsById.get(itemId("ServiceAccount", subNs, sub.name));
      if (saItem) {
        addRelation(saItem.id, rbItem.id, "rbac");
      }
    }
  }

  // 9. Compute cluster stats
  const services = serviceDocs.map((s) => s.item);
  const stats: K8sClusterStats = {
    totalPods: allPods.length,
    runningPods: allPods.filter((p) => p.phase === "Running").length,
    pendingPods: allPods.filter((p) => p.phase === "Pending").length,
    errorPods: allPods.filter((p) => p.phase === "ConfigError" || p.status === "Error").length,
    readyNodes: nodes.filter((n) => n.ready).length,
    totalNodes: nodes.length,
    servicesWithEndpoints: services.filter((s) => (s.endpoints?.length ?? 0) > 0).length,
    totalServices: services.length,
  };

  const state: K8sClusterState = {
    nodes,
    items,
    relations,
    events,
    warnings,
    stats,
  };
  CLUSTER_CONTEXT.set(state, ctx);
  return { ok: true, state };
}

// ---------- Interactive traces ----------

export function traceApplyLifecycle(state: K8sClusterState): TrafficTrace {
  const emit = makeEventFactory();
  const events: K8sEvent[] = [];
  const hops: K8sFlowHop[] = [];

  const firstDeploy = state.items.find((i) => i.kind === "Deployment");
  const pods = state.items.filter((i) => i.kind === "Pod");
  const runningPod = pods.find((p) => p.phase === "Running" && p.nodeName);
  const problemPod = pods.find((p) => p.phase === "ConfigError" || p.phase === "Pending");
  const subjectName = firstDeploy ? `Deployment/${firstDeploy.name}` : pods[0] ? `Pod/${pods[0].name}` : "manifest";

  hops.push({
    from: "external:client",
    to: "cp:apiserver",
    label: l(`kubectl apply gửi ${subjectName} tới API Server`, `kubectl apply submits ${subjectName} to API Server`),
    status: "ok",
  });
  events.push(
    emit(
      "apiserver",
      "Normal",
      subjectName,
      "Validated",
      l(
        `API Server xác thực và chấp nhận manifest cho ${subjectName}.`,
        `API Server validated and admitted manifest for ${subjectName}.`,
      ),
    ),
  );

  hops.push({
    from: "cp:apiserver",
    to: "cp:etcd",
    label: l("Lưu trạng thái mong muốn vào etcd", "Persist desired state in etcd"),
    status: "ok",
  });
  events.push(
    emit(
      "etcd",
      "Normal",
      subjectName,
      "Persisted",
      l(`etcd ghi nhận cấu hình mới của ${subjectName}.`, `etcd stored the desired state of ${subjectName}.`),
    ),
  );

  hops.push({
    from: "cp:etcd",
    to: "cp:controller",
    label: firstDeploy
      ? l(
          `Controller Manager đối chiếu, tạo ${firstDeploy.replicas ?? 1} Pod cho ${firstDeploy.name}`,
          `Controller Manager reconciles ${firstDeploy.replicas ?? 1} Pod(s) for ${firstDeploy.name}`,
        )
      : l("Controller Manager đối chiếu trạng thái cluster", "Controller Manager reconciles cluster state"),
    status: "ok",
  });
  events.push(
    emit(
      "controller",
      "Normal",
      subjectName,
      "Reconciled",
      l(
        `Controller Manager đồng bộ ${pods.length} Pod theo trạng thái mong muốn.`,
        `Controller Manager reconciled ${pods.length} desired Pod(s).`,
      ),
    ),
  );

  hops.push({
    from: "cp:controller",
    to: "cp:scheduler",
    label: l("Scheduler chọn Node phù hợp cho từng Pod", "Scheduler selects an eligible Node for each Pod"),
    status: "ok",
  });

  if (runningPod && runningPod.nodeName) {
    const nodeAnchor = `node:${runningPod.nodeName}`;
    hops.push({
      from: "cp:scheduler",
      to: nodeAnchor,
      label: l(
        `Gán ${runningPod.name} vào Node ${runningPod.nodeName}`,
        `Bind ${runningPod.name} to Node ${runningPod.nodeName}`,
      ),
      status: "ok",
    });
    hops.push({
      from: nodeAnchor,
      to: runningPod.id,
      label: l(
        `Kubelet trên ${runningPod.nodeName} khởi chạy ${runningPod.name}`,
        `Kubelet on ${runningPod.nodeName} starts ${runningPod.name}`,
      ),
      status: "ok",
    });
    events.push(
      emit(
        "kubelet",
        "Normal",
        `Pod/${runningPod.name}`,
        "Running",
        l(
          `Kubelet trên ${runningPod.nodeName} đưa ${runningPod.name} vào trạng thái Running.`,
          `Kubelet on ${runningPod.nodeName} brought ${runningPod.name} to Running.`,
        ),
      ),
    );
  }

  if (problemPod) {
    const isErr = problemPod.phase === "ConfigError" || problemPod.status === "Error";
    hops.push({
      from: "cp:scheduler",
      to: problemPod.id,
      label: isErr
        ? l(`${problemPod.name} lỗi cấu hình (${problemPod.reason ?? "Error"})`, `${problemPod.name} config error (${problemPod.reason ?? "Error"})`)
        : l(`${problemPod.name} kẹt ở trạng thái Pending`, `${problemPod.name} stuck in Pending`),
      status: isErr ? "error" : "blocked",
    });
    events.push(
      emit(
        isErr ? "kubelet" : "scheduler",
        "Warning",
        `Pod/${problemPod.name}`,
        problemPod.reason ?? "Pending",
        problemPod.detail ??
          l(`Pod ${problemPod.name} chưa chạy được.`, `Pod ${problemPod.name} could not start.`),
      ),
    );
  }

  const ok = state.stats.errorPods === 0 && state.stats.pendingPods === 0;
  const summary = ok
    ? l(
        `Vòng đời apply hoàn tất: ${state.stats.runningPods}/${state.stats.totalPods} Pod đang Running trên ${state.stats.readyNodes} Node.`,
        `Apply lifecycle complete: ${state.stats.runningPods}/${state.stats.totalPods} Pod(s) Running across ${state.stats.readyNodes} Node(s).`,
      )
    : l(
        `Lệnh apply đã lưu vào etcd nhưng còn ${state.stats.pendingPods} Pod Pending và ${state.stats.errorPods} Pod lỗi.`,
        `Apply persisted to etcd, but ${state.stats.pendingPods} Pod(s) are Pending and ${state.stats.errorPods} in Error.`,
      );

  return { kind: "reconcile", ok, summary, hops, events };
}

export function simulateKillPod(
  state: K8sClusterState,
  preferredPodId?: string,
): { killedPod: K8sWorkloadItem | null; trace: TrafficTrace } {
  const emit = makeEventFactory();
  const runningPods = state.items.filter((i) => i.kind === "Pod" && i.phase === "Running");

  let target: K8sWorkloadItem | undefined;
  if (preferredPodId) {
    target = runningPods.find((p) => p.id === preferredPodId);
  }
  if (!target) {
    target = runningPods.find((p) => p.owners.some((o) => o.kind === "Deployment" || o.kind === "ReplicaSet"));
  }
  if (!target) {
    target = runningPods[0];
  }

  if (!target) {
    return {
      killedPod: null,
      trace: {
        kind: "self-heal",
        ok: false,
        summary: l("Không có Pod Running nào để mô phỏng sự cố.", "No Running Pod available to simulate a crash."),
        hops: [],
        events: [
          emit(
            "kubelet",
            "Warning",
            "Cluster",
            "NoRunningPod",
            l("Cluster hiện không có Pod nào ở trạng thái Running.", "No Pods are currently Running in the cluster."),
          ),
        ],
      },
    };
  }

  const controllerOwner = target.owners.find((o) => o.kind === "Deployment" || o.kind === "ReplicaSet");
  if (controllerOwner) {
    const currentNode = state.nodes.find((n) => n.name === target.nodeName && n.ready && !n.unschedulable);
    const fallbackNode = state.nodes.find((n) => n.ready && !n.unschedulable);
    const targetNodeName = currentNode?.name ?? fallbackNode?.name ?? target.nodeName ?? "worker-1";
    const targetNodeId = `node:${targetNodeName}`;

    const hops: K8sFlowHop[] = [
      {
        from: target.id,
        to: "cp:controller",
        label: l(
          `Pod ${target.name} dừng đột ngột; Controller Manager phát hiện thiếu replica`,
          `Pod ${target.name} crashed; Controller Manager detects replica drift`,
        ),
        status: "ok",
      },
      {
        from: "cp:controller",
        to: "cp:scheduler",
        label: l(
          `${controllerOwner.kind}/${controllerOwner.name} tạo Pod thay thế và đưa vào hàng đợi lập lịch`,
          `${controllerOwner.kind}/${controllerOwner.name} creates replacement Pod for scheduling`,
        ),
        status: "ok",
      },
      {
        from: "cp:scheduler",
        to: targetNodeId,
        label: l(
          `Scheduler gán Pod thay thế vào Node ${targetNodeName}; Kubelet khởi chạy lại`,
          `Scheduler places replacement Pod on Node ${targetNodeName}; Kubelet starts it`,
        ),
        status: "ok",
      },
    ];

    const events: K8sEvent[] = [
      emit(
        "kubelet",
        "Warning",
        `Pod/${target.name}`,
        "Killing",
        l(`Mô phỏng sự cố: dừng Pod ${target.name}.`, `Simulated crash: terminated Pod ${target.name}.`),
      ),
      emit(
        "controller",
        "Normal",
        `${controllerOwner.kind}/${controllerOwner.name}`,
        "SuccessfulCreate",
        l(
          `Controller Manager tự tạo Pod thay thế để giữ đúng số replicas khai báo.`,
          `Controller Manager recreated a Pod to maintain desired replicas.`,
        ),
      ),
      emit(
        "scheduler",
        "Normal",
        `Pod/${target.name}`,
        "Scheduled",
        l(
          `Scheduler gán Pod thay thế vào Node ${targetNodeName} và Pod chạy lại bình thường.`,
          `Replacement Pod scheduled onto Node ${targetNodeName} and recovered.`,
        ),
      ),
    ];

    return {
      killedPod: target,
      trace: {
        kind: "self-heal",
        ok: true,
        summary: l(
          `Tự hồi phục thành công: ${controllerOwner.kind}/${controllerOwner.name} tạo lại Pod thay cho ${target.name} trên Node ${targetNodeName}.`,
          `Self-healed: ${controllerOwner.kind}/${controllerOwner.name} replaced ${target.name} on Node ${targetNodeName}.`,
        ),
        hops,
        events,
      },
    };
  }

  // Standalone Pod — no controller to self-heal
  const hops: K8sFlowHop[] = [
    {
      from: target.id,
      to: "cp:apiserver",
      label: l(
        `Pod độc lập ${target.name} dừng hẳn — không có controller nào tạo lại`,
        `Standalone Pod ${target.name} terminated — no Controller to recreate it`,
      ),
      status: "error",
    },
  ];
  const events: K8sEvent[] = [
    emit(
      "kubelet",
      "Warning",
      `Pod/${target.name}`,
      "Killing",
      l(`Pod độc lập ${target.name} dừng đột ngột.`, `Standalone Pod ${target.name} crashed.`),
    ),
    emit(
      "controller",
      "Warning",
      `Pod/${target.name}`,
      "NoController",
      l(
        `Pod ${target.name} không thuộc Deployment hay ReplicaSet nên không tự hồi phục.`,
        `Pod ${target.name} has no Deployment or ReplicaSet owner and will not self-heal.`,
      ),
    ),
  ];

  return {
    killedPod: target,
    trace: {
      kind: "self-heal",
      ok: false,
      summary: l(
        `Pod độc lập ${target.name} dừng hẳn và không tự tạo lại vì không có Deployment/ReplicaSet quản lý.`,
        `Standalone Pod ${target.name} terminated permanently because no Deployment/ReplicaSet manages it.`,
      ),
      hops,
      events,
    },
  };
}

// ---------- NetworkPolicy evaluation helpers ----------

function peerMatchesPod(
  peer: ParsedNetPolPeer,
  pod: K8sWorkloadItem,
  policyNamespace: string,
  nsLabels: Record<string, Record<string, string>>,
): boolean {
  if (!peer.podSelector && !peer.namespaceSelector) {
    return Boolean(peer.ipBlock);
  }
  if (peer.podSelector && peer.namespaceSelector) {
    const podNsLabels = nsLabels[pod.namespace] ?? { "kubernetes.io/metadata.name": pod.namespace };
    return (
      matchesLabelSelector(peer.namespaceSelector, podNsLabels) &&
      matchesLabelSelector(peer.podSelector, pod.labels)
    );
  }
  if (peer.podSelector) {
    return pod.namespace === policyNamespace && matchesLabelSelector(peer.podSelector, pod.labels);
  }
  if (peer.namespaceSelector) {
    const podNsLabels = nsLabels[pod.namespace] ?? { "kubernetes.io/metadata.name": pod.namespace };
    return matchesLabelSelector(peer.namespaceSelector, podNsLabels);
  }
  return false;
}

function evaluateIngressPolicyForPod(
  ctx: ParsedClusterContext | undefined,
  targetPod: K8sWorkloadItem,
  sourcePod: K8sWorkloadItem | null,
  targetPorts: (number | string)[],
): { allowed: boolean; policy?: ParsedNetworkPolicy } {
  if (!ctx) return { allowed: true };
  const matchingPolicies = ctx.networkPolicies.filter(
    (np) =>
      np.namespace === targetPod.namespace &&
      np.policyTypes.has("Ingress") &&
      matchesLabelSelector(np.podSelector, targetPod.labels),
  );
  if (matchingPolicies.length === 0) return { allowed: true };

  for (const np of matchingPolicies) {
    for (const rule of np.ingress) {
      const portOk =
        rule.ports.length === 0 ||
        targetPorts.length === 0 ||
        rule.ports.some((rp) => targetPorts.some((tp) => String(tp) === String(rp)));
      if (!portOk) continue;

      if (!rule.hasPeersField) {
        return { allowed: true, policy: np };
      }
      if (sourcePod) {
        if (rule.peers.some((peer) => peerMatchesPod(peer, sourcePod, np.namespace, ctx.nsLabels))) {
          return { allowed: true, policy: np };
        }
      } else {
        // External / Ingress traffic: allow if any peer allows ipBlock or empty selectors
        if (
          rule.peers.some(
            (peer) =>
              peer.ipBlock ||
              (peer.podSelector &&
                Object.keys(peer.podSelector.matchLabels).length === 0 &&
                peer.podSelector.matchExpressions.length === 0),
          )
        ) {
          return { allowed: true, policy: np };
        }
      }
    }
  }

  return { allowed: false, ...(matchingPolicies[0] ? { policy: matchingPolicies[0] } : {}) };
}

function evaluateEgressPolicyForPod(
  ctx: ParsedClusterContext | undefined,
  sourcePod: K8sWorkloadItem,
  targetPod: K8sWorkloadItem,
  targetPorts: (number | string)[],
): { allowed: boolean; policy?: ParsedNetworkPolicy } {
  if (!ctx) return { allowed: true };
  const matchingPolicies = ctx.networkPolicies.filter(
    (np) =>
      np.namespace === sourcePod.namespace &&
      np.policyTypes.has("Egress") &&
      matchesLabelSelector(np.podSelector, sourcePod.labels),
  );
  if (matchingPolicies.length === 0) return { allowed: true };

  for (const np of matchingPolicies) {
    for (const rule of np.egress) {
      const portOk =
        rule.ports.length === 0 ||
        targetPorts.length === 0 ||
        rule.ports.some((rp) => targetPorts.some((tp) => String(tp) === String(rp)));
      if (!portOk) continue;
      if (!rule.hasPeersField) return { allowed: true, policy: np };
      if (rule.peers.some((peer) => peerMatchesPod(peer, targetPod, np.namespace, ctx.nsLabels))) {
        return { allowed: true, policy: np };
      }
    }
  }

  return { allowed: false, ...(matchingPolicies[0] ? { policy: matchingPolicies[0] } : {}) };
}

// ---------- HTTP traffic simulation ----------

export function simulateHttpRequest(state: K8sClusterState, query?: K8sHttpQuery): TrafficTrace {
  const emit = makeEventFactory();
  const events: K8sEvent[] = [];
  const hops: K8sFlowHop[] = [];
  const reqPath = query?.path || "/";
  const reqHost = query?.host;
  const ctx = CLUSTER_CONTEXT.get(state);

  // Build candidate Ingress routes (from context or fallback to item fields)
  const routes: ParsedIngressRoute[] = ctx?.ingressRoutes.length
    ? ctx.ingressRoutes
    : state.items
        .filter((i) => i.kind === "Ingress" && i.backendService)
        .map((i) => ({
          ingressId: i.id,
          ingressName: i.name,
          namespace: i.namespace,
          ...(i.host ? { host: i.host } : {}),
          path: i.path ?? "/",
          serviceName: i.backendService ?? "",
        }));

  const ingresses = state.items.filter((i) => i.kind === "Ingress");
  const matchedRoutes = routes.filter((r) => {
    const hostOk = !r.host || !reqHost || r.host === reqHost;
    const pathOk = reqPath.startsWith(r.path);
    return hostOk && pathOk;
  });
  matchedRoutes.sort((a, b) => b.path.length - a.path.length);
  const matchedRoute = matchedRoutes[0];

  let prevAnchor = "external:client";
  let targetService: K8sWorkloadItem | undefined;

  if (matchedRoute) {
    hops.push({
      from: "external:client",
      to: matchedRoute.ingressId,
      label: l(
        `HTTP GET ${reqHost ?? ""}${reqPath} tới Ingress/${matchedRoute.ingressName}`,
        `HTTP GET ${reqHost ?? ""}${reqPath} reaches Ingress/${matchedRoute.ingressName}`,
      ),
      status: "ok",
    });
    prevAnchor = matchedRoute.ingressId;
    targetService = state.items.find(
      (i) => i.kind === "Service" && i.namespace === matchedRoute.namespace && i.name === matchedRoute.serviceName,
    );

    if (!targetService) {
      hops.push({
        from: matchedRoute.ingressId,
        to: "cp:apiserver",
        label: l(
          `503 Service Unavailable — không tìm thấy Service "${matchedRoute.serviceName}"`,
          `503 Service Unavailable — Service "${matchedRoute.serviceName}" not found`,
        ),
        status: "error",
      });
      events.push(
        emit(
          "kube-proxy",
          "Warning",
          `Ingress/${matchedRoute.ingressName}`,
          "BackendNotFound",
          l(
            `Ingress/${matchedRoute.ingressName} trỏ tới Service "${matchedRoute.serviceName}" không tồn tại.`,
            `Ingress/${matchedRoute.ingressName} points to missing Service "${matchedRoute.serviceName}".`,
          ),
        ),
      );
      return {
        kind: "http",
        ok: false,
        summary: l(
          `503: Ingress/${matchedRoute.ingressName} không tìm thấy Service "${matchedRoute.serviceName}".`,
          `503: Ingress/${matchedRoute.ingressName} could not find Service "${matchedRoute.serviceName}".`,
        ),
        hops,
        events,
      };
    }
  } else if (ingresses.length > 0 && !query?.serviceFallback) {
    const firstIng = ingresses[0]!;
    hops.push({
      from: "external:client",
      to: firstIng.id,
      label: l(
        `404 Not Found — không có rule nào khớp ${reqHost ?? "*"}${reqPath}`,
        `404 Not Found — no Ingress rule matches ${reqHost ?? "*"}${reqPath}`,
      ),
      status: "blocked",
    });
    events.push(
      emit(
        "kube-proxy",
        "Warning",
        `Ingress/${firstIng.name}`,
        "RouteNotFound",
        l(
          `Không có rule Ingress nào khớp đường dẫn ${reqHost ?? "*"}${reqPath}.`,
          `No Ingress rule matched ${reqHost ?? "*"}${reqPath}.`,
        ),
      ),
    );
    return {
      kind: "http",
      ok: false,
      summary: l(
        `404 Not Found: không có rule Ingress nào khớp ${reqHost ?? ""}${reqPath}.`,
        `404 Not Found: no Ingress rule matches ${reqHost ?? ""}${reqPath}.`,
      ),
      hops,
      events,
    };
  } else {
    targetService = query?.serviceFallback
      ? state.items.find((i) => i.kind === "Service" && i.name === query.serviceFallback)
      : state.items.find((i) => i.kind === "Service");

    if (!targetService) {
      hops.push({
        from: "external:client",
        to: "cp:apiserver",
        label: l("Không tìm thấy Ingress hay Service đích", "No target Ingress or Service found"),
        status: "error",
      });
      return {
        kind: "http",
        ok: false,
        summary: l(
          "Không tìm thấy Ingress hoặc Service nào để nhận HTTP request.",
          "No Ingress or Service found to handle the HTTP request.",
        ),
        hops,
        events: [
          emit(
            "kube-proxy",
            "Warning",
            "Cluster",
            "NoService",
            l("Cluster chưa có Service nào nhận lưu lượng HTTP.", "Cluster has no Service to receive HTTP traffic."),
          ),
        ],
      };
    }
  }

  const endpointIds = targetService.endpoints ?? [];
  if (endpointIds.length === 0) {
    const selStr = targetService.selector ? formatLabels(targetService.selector) : "{}";
    hops.push({
      from: prevAnchor,
      to: targetService.id,
      label: l(
        `503 No Endpoints — Service/${targetService.name} không có Pod khớp selector ${selStr}`,
        `503 No Endpoints — Service/${targetService.name} has 0 Pods matching ${selStr}`,
      ),
      status: "error",
    });
    events.push(
      emit(
        "kube-proxy",
        "Warning",
        `Service/${targetService.name}`,
        "NoEndpoints",
        l(
          `503 Service Unavailable: Service/${targetService.name} (selector ${selStr}) có 0 Endpoints.`,
          `503 Service Unavailable: Service/${targetService.name} (selector ${selStr}) has 0 Endpoints.`,
        ),
      ),
    );
    return {
      kind: "http",
      ok: false,
      summary: l(
        `503 No Endpoints: Service/${targetService.name} không khớp Pod Running nào (kiểm tra selector ${selStr}).`,
        `503 No Endpoints: Service/${targetService.name} matched 0 Running Pods (check selector ${selStr}).`,
      ),
      hops,
      events,
    };
  }

  hops.push({
    from: prevAnchor,
    to: targetService.id,
    label: l(
      `Chuyển tiếp tới Service/${targetService.name} (${endpointIds.length} Endpoints)`,
      `Forward to Service/${targetService.name} (${endpointIds.length} Endpoint(s))`,
    ),
    status: "ok",
  });

  const targetPod = state.items.find((i) => i.id === endpointIds[0]);
  if (!targetPod) {
    return {
      kind: "http",
      ok: false,
      summary: l("Endpoint không trỏ tới Pod hợp lệ.", "Endpoint does not reference a valid Pod."),
      hops,
      events,
    };
  }

  const servicePorts = (targetService.ports ?? []).flatMap((p) =>
    p.targetPort !== undefined ? [p.targetPort, p.port] : [p.port],
  );
  const netpolCheck = evaluateIngressPolicyForPod(ctx, targetPod, null, servicePorts);
  if (!netpolCheck.allowed) {
    const polName = netpolCheck.policy?.name ?? "NetworkPolicy";
    hops.push({
      from: targetService.id,
      to: netpolCheck.policy?.id ?? targetPod.id,
      label: l(
        `NetworkPolicy/${polName} chặn lưu lượng trước khi tới ${targetPod.name}`,
        `Blocked by NetworkPolicy/${polName} before reaching ${targetPod.name}`,
      ),
      status: "blocked",
    });
    events.push(
      emit(
        "netpol",
        "Warning",
        `Pod/${targetPod.name}`,
        "TrafficBlocked",
        l(
          `NetworkPolicy/${polName} chặn HTTP request tới Pod/${targetPod.name}.`,
          `NetworkPolicy/${polName} blocked HTTP traffic to Pod/${targetPod.name}.`,
        ),
      ),
    );
    return {
      kind: "http",
      ok: false,
      summary: l(
        `Bị chặn: NetworkPolicy/${polName} từ chối kết nối tới Pod/${targetPod.name}.`,
        `Blocked: NetworkPolicy/${polName} denied traffic to Pod/${targetPod.name}.`,
      ),
      hops,
      events,
    };
  }

  hops.push({
    from: targetService.id,
    to: targetPod.id,
    label: l(
      `200 OK — Pod/${targetPod.name} (${targetPod.nodeName ?? "node"}) phản hồi`,
      `200 OK — Pod/${targetPod.name} (${targetPod.nodeName ?? "node"}) responded`,
    ),
    status: "ok",
  });
  events.push(
    emit(
      "kube-proxy",
      "Normal",
      `Pod/${targetPod.name}`,
      "RequestServed",
      l(
        `200 OK: lưu lượng ${reqHost ?? ""}${reqPath} đi qua Service/${targetService.name} tới Pod/${targetPod.name}.`,
        `200 OK: ${reqHost ?? ""}${reqPath} routed via Service/${targetService.name} to Pod/${targetPod.name}.`,
      ),
    ),
  );

  return {
    kind: "http",
    ok: true,
    summary: l(
      `200 OK: ${reqHost ?? ""}${reqPath} → Service/${targetService.name} → Pod/${targetPod.name}.`,
      `200 OK: ${reqHost ?? ""}${reqPath} → Service/${targetService.name} → Pod/${targetPod.name}.`,
    ),
    hops,
    events,
  };
}

// ---------- Pod-to-Pod traffic simulation ----------

export function simulatePodTraffic(state: K8sClusterState, query: K8sPodTrafficQuery): TrafficTrace {
  const emit = makeEventFactory();
  const events: K8sEvent[] = [];
  const hops: K8sFlowHop[] = [];
  const ctx = CLUSTER_CONTEXT.get(state);

  const sourcePod = state.items.find(
    (i) =>
      i.kind === "Pod" &&
      i.namespace === query.namespace &&
      i.phase === "Running" &&
      (i.name === query.fromPodPrefix ||
        i.name.startsWith(`${query.fromPodPrefix}-`) ||
        i.name.startsWith(query.fromPodPrefix)),
  );

  if (!sourcePod) {
    const msg = l(
      `Không tìm thấy Pod nguồn Running khớp tiền tố "${query.fromPodPrefix}" trong namespace ${query.namespace}.`,
      `No Running source Pod matching prefix "${query.fromPodPrefix}" in namespace ${query.namespace}.`,
    );
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: msg,
      hops: [],
      events: [emit("netpol", "Warning", `Pod/${query.fromPodPrefix}`, "SourcePodNotFound", msg)],
    };
  }

  const targetService = state.items.find(
    (i) => i.kind === "Service" && i.namespace === query.namespace && i.name === query.toService,
  );
  if (!targetService) {
    const msg = l(
      `Không tìm thấy Service/${query.toService} trong namespace ${query.namespace}.`,
      `Service/${query.toService} not found in namespace ${query.namespace}.`,
    );
    hops.push({ from: sourcePod.id, to: "cp:apiserver", label: msg, status: "error" });
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: msg,
      hops,
      events: [emit("kube-proxy", "Warning", `Service/${query.toService}`, "ServiceNotFound", msg)],
    };
  }

  const endpointIds = targetService.endpoints ?? [];
  if (endpointIds.length === 0) {
    const msg = l(
      `Service/${targetService.name} có 0 Endpoints nên ${sourcePod.name} không kết nối được.`,
      `Service/${targetService.name} has 0 Endpoints; ${sourcePod.name} cannot connect.`,
    );
    hops.push({ from: sourcePod.id, to: targetService.id, label: msg, status: "error" });
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: msg,
      hops,
      events: [emit("kube-proxy", "Warning", `Service/${targetService.name}`, "NoEndpoints", msg)],
    };
  }

  const targetPod = state.items.find((i) => i.id === endpointIds[0]);
  if (!targetPod) {
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: l("Endpoint đích không hợp lệ.", "Target Endpoint is invalid."),
      hops,
      events,
    };
  }

  const servicePorts = (targetService.ports ?? []).flatMap((p) =>
    p.targetPort !== undefined ? [p.targetPort, p.port] : [p.port],
  );

  // Evaluate Egress on sourcePod
  const egressCheck = evaluateEgressPolicyForPod(ctx, sourcePod, targetPod, servicePorts);
  if (!egressCheck.allowed) {
    const polName = egressCheck.policy?.name ?? "NetworkPolicy";
    hops.push({
      from: sourcePod.id,
      to: egressCheck.policy?.id ?? targetService.id,
      label: l(
        `NetworkPolicy/${polName} chặn Egress từ Pod/${sourcePod.name}`,
        `NetworkPolicy/${polName} blocked Egress from Pod/${sourcePod.name}`,
      ),
      status: "blocked",
    });
    events.push(
      emit(
        "netpol",
        "Warning",
        `Pod/${sourcePod.name}`,
        "EgressBlocked",
        l(
          `NetworkPolicy/${polName} chặn lưu lượng Egress từ ${sourcePod.name} tới ${targetPod.name}.`,
          `NetworkPolicy/${polName} blocked Egress from ${sourcePod.name} to ${targetPod.name}.`,
        ),
      ),
    );
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: l(
        `Bị chặn (Egress): NetworkPolicy/${polName} ngăn ${sourcePod.name} kết nối tới Service/${targetService.name}.`,
        `Blocked (Egress): NetworkPolicy/${polName} denied ${sourcePod.name} reaching Service/${targetService.name}.`,
      ),
      hops,
      events,
    };
  }

  hops.push({
    from: sourcePod.id,
    to: targetService.id,
    label: l(
      `${sourcePod.name} gửi yêu cầu tới Service/${targetService.name}`,
      `${sourcePod.name} sends request to Service/${targetService.name}`,
    ),
    status: "ok",
  });

  // Evaluate Ingress on targetPod
  const ingressCheck = evaluateIngressPolicyForPod(ctx, targetPod, sourcePod, servicePorts);
  if (!ingressCheck.allowed) {
    const polName = ingressCheck.policy?.name ?? "NetworkPolicy";
    hops.push({
      from: targetService.id,
      to: ingressCheck.policy?.id ?? targetPod.id,
      label: l(
        `NetworkPolicy/${polName} chặn Ingress từ ${sourcePod.name} tới ${targetPod.name}`,
        `NetworkPolicy/${polName} blocked Ingress from ${sourcePod.name} to ${targetPod.name}`,
      ),
      status: "blocked",
    });
    events.push(
      emit(
        "netpol",
        "Warning",
        `Pod/${targetPod.name}`,
        "IngressBlocked",
        l(
          `NetworkPolicy/${polName} từ chối kết nối từ ${sourcePod.name} (${formatLabels(sourcePod.labels)}) tới ${targetPod.name}.`,
          `NetworkPolicy/${polName} denied traffic from ${sourcePod.name} (${formatLabels(sourcePod.labels)}) to ${targetPod.name}.`,
        ),
      ),
    );
    return {
      kind: "pod-to-pod",
      ok: false,
      summary: l(
        `Bị chặn: NetworkPolicy/${polName} ngăn ${sourcePod.name} kết nối tới ${targetPod.name} qua Service/${targetService.name}.`,
        `Blocked: NetworkPolicy/${polName} denied ${sourcePod.name} reaching ${targetPod.name} via Service/${targetService.name}.`,
      ),
      hops,
      events,
    };
  }

  const allowDetail = ingressCheck.policy
    ? l(
        `NetworkPolicy/${ingressCheck.policy.name} cho phép → tới ${targetPod.name}`,
        `Allowed by NetworkPolicy/${ingressCheck.policy.name} → reached ${targetPod.name}`,
      )
    : l(
        `Cho phép (không có NetworkPolicy chặn) → tới ${targetPod.name}`,
        `Allowed (no blocking NetworkPolicy) → reached ${targetPod.name}`,
      );

  hops.push({
    from: targetService.id,
    to: targetPod.id,
    label: allowDetail,
    status: "ok",
  });
  events.push(
    emit(
      "netpol",
      "Normal",
      `Pod/${targetPod.name}`,
      "TrafficAllowed",
      l(
        `Cho phép kết nối từ ${sourcePod.name} qua Service/${targetService.name} tới ${targetPod.name}.`,
        `Traffic from ${sourcePod.name} via Service/${targetService.name} to ${targetPod.name} is allowed.`,
      ),
    ),
  );

  return {
    kind: "pod-to-pod",
    ok: true,
    summary: l(
      `Cho phép: ${sourcePod.name} → Service/${targetService.name} → ${targetPod.name}.`,
      `Allowed: ${sourcePod.name} → Service/${targetService.name} → ${targetPod.name}.`,
    ),
    hops,
    events,
  };
}

// ---------- RBAC evaluation ----------

function rbacResourceMatches(ruleResources: string[], queried: string): boolean {
  const q = queried.toLowerCase();
  const qPlural = q.endsWith("s") ? q : `${q}s`;
  const qSingular = q.endsWith("s") ? q.slice(0, -1) : q;
  return ruleResources.some((r) => {
    const low = r.toLowerCase();
    return low === "*" || low === q || low === qPlural || low === qSingular;
  });
}

function rbacVerbMatches(ruleVerbs: string[], queried: string): boolean {
  const q = queried.toLowerCase();
  return ruleVerbs.some((v) => {
    const low = v.toLowerCase();
    return low === "*" || low === q;
  });
}

export function evaluateRbac(state: K8sClusterState, query: K8sRbacQuery): TrafficTrace {
  const emit = makeEventFactory();
  const events: K8sEvent[] = [];
  const hops: K8sFlowHop[] = [];
  const ctx = CLUSTER_CONTEXT.get(state);

  const saItem = state.items.find(
    (i) => i.kind === "ServiceAccount" && i.namespace === query.namespace && i.name === query.serviceAccount,
  );
  const saAnchor = saItem ? saItem.id : "external:client";
  const actionStr = `${query.verb} ${query.resource}`;

  const matchingBindings = (ctx?.roleBindings ?? []).filter((b) => {
    if (b.kind === "RoleBinding" && b.namespace !== query.namespace) return false;
    return b.subjects.some((sub) => {
      if (sub.kind !== "ServiceAccount" || sub.name !== query.serviceAccount) return false;
      const effectiveNs = sub.namespace ?? (b.namespace || "default");
      return effectiveNs === query.namespace;
    });
  });

  if (matchingBindings.length === 0) {
    hops.push({
      from: saAnchor,
      to: "cp:apiserver",
      label: l(
        `403 Forbidden — không có RoleBinding/ClusterRoleBinding nào cho ServiceAccount/${query.serviceAccount}`,
        `403 Forbidden — no RoleBinding/ClusterRoleBinding for ServiceAccount/${query.serviceAccount}`,
      ),
      status: "blocked",
    });
    const msg = l(
      `Từ chối (403): ServiceAccount/${query.serviceAccount} (namespace ${query.namespace}) chưa được gán quyền "${actionStr}".`,
      `Denied (403): ServiceAccount/${query.serviceAccount} (namespace ${query.namespace}) has no binding granting "${actionStr}".`,
    );
    events.push(emit("rbac", "Warning", `ServiceAccount/${query.serviceAccount}`, "Forbidden", msg));
    return { kind: "rbac", ok: false, summary: msg, hops, events };
  }

  let firstResolvedPair: { binding: ParsedRoleBinding; role: ParsedRole } | null = null;
  let firstMissingRoleBinding: ParsedRoleBinding | null = null;

  for (const binding of matchingBindings) {
    const role = (ctx?.roles ?? []).find(
      (r) =>
        r.kind === binding.roleRefKind &&
        r.name === binding.roleRefName &&
        (r.kind === "ClusterRole" || r.namespace === binding.namespace),
    );
    if (!role) {
      if (!firstMissingRoleBinding) firstMissingRoleBinding = binding;
      continue;
    }
    if (!firstResolvedPair) firstResolvedPair = { binding, role };

    const granted = role.rules.some(
      (rule) => rbacVerbMatches(rule.verbs, query.verb) && rbacResourceMatches(rule.resources, query.resource),
    );
    if (granted) {
      hops.push({
        from: saAnchor,
        to: binding.id,
        label: l(
          `ServiceAccount/${query.serviceAccount} khớp ${binding.kind}/${binding.name}`,
          `ServiceAccount/${query.serviceAccount} matches ${binding.kind}/${binding.name}`,
        ),
        status: "ok",
      });
      hops.push({
        from: binding.id,
        to: role.id,
        label: l(
          `${role.kind}/${role.name} cấp quyền "${actionStr}"`,
          `${role.kind}/${role.name} grants "${actionStr}"`,
        ),
        status: "ok",
      });
      hops.push({
        from: role.id,
        to: "cp:apiserver",
        label: l(`API Server cho phép "${actionStr}"`, `API Server allows "${actionStr}"`),
        status: "ok",
      });
      const msg = l(
        `Cho phép: ServiceAccount/${query.serviceAccount} có quyền "${actionStr}" qua ${binding.kind}/${binding.name} → ${role.kind}/${role.name}.`,
        `Allowed: ServiceAccount/${query.serviceAccount} may "${actionStr}" via ${binding.kind}/${binding.name} → ${role.kind}/${role.name}.`,
      );
      events.push(emit("rbac", "Normal", `ServiceAccount/${query.serviceAccount}`, "Allowed", msg));
      return { kind: "rbac", ok: true, summary: msg, hops, events };
    }
  }

  if (firstResolvedPair) {
    const { binding, role } = firstResolvedPair;
    hops.push({
      from: saAnchor,
      to: binding.id,
      label: l(`Khớp ${binding.kind}/${binding.name}`, `Matched ${binding.kind}/${binding.name}`),
      status: "ok",
    });
    hops.push({
      from: binding.id,
      to: role.id,
      label: l(`Kiểm tra rule trong ${role.kind}/${role.name}`, `Check rules in ${role.kind}/${role.name}`),
      status: "ok",
    });
    hops.push({
      from: role.id,
      to: "cp:apiserver",
      label: l(
        `403 Forbidden — ${role.kind}/${role.name} không cấp quyền "${actionStr}"`,
        `403 Forbidden — ${role.kind}/${role.name} does not grant "${actionStr}"`,
      ),
      status: "blocked",
    });
    const msg = l(
      `Từ chối (403): ${role.kind}/${role.name} không có rule cho "${actionStr}".`,
      `Denied (403): ${role.kind}/${role.name} has no rule granting "${actionStr}".`,
    );
    events.push(emit("rbac", "Warning", `ServiceAccount/${query.serviceAccount}`, "Forbidden", msg));
    return { kind: "rbac", ok: false, summary: msg, hops, events };
  }

  const missing = firstMissingRoleBinding!;
  hops.push({
    from: saAnchor,
    to: missing.id,
    label: l(`Khớp ${missing.kind}/${missing.name}`, `Matched ${missing.kind}/${missing.name}`),
    status: "ok",
  });
  hops.push({
    from: missing.id,
    to: "cp:apiserver",
    label: l(
      `403 Forbidden — không tìm thấy ${missing.roleRefKind}/${missing.roleRefName}`,
      `403 Forbidden — ${missing.roleRefKind}/${missing.roleRefName} not found`,
    ),
    status: "blocked",
  });
  const msg = l(
    `Từ chối (403): ${missing.kind}/${missing.name} tham chiếu tới ${missing.roleRefKind}/${missing.roleRefName} không tồn tại.`,
    `Denied (403): ${missing.kind}/${missing.name} references missing ${missing.roleRefKind}/${missing.roleRefName}.`,
  );
  events.push(emit("rbac", "Warning", `ServiceAccount/${query.serviceAccount}`, "Forbidden", msg));
  return { kind: "rbac", ok: false, summary: msg, hops, events };
}

// ---------- YAML-as-source-of-truth helpers ----------

function serializeDocs(docs: Document[]): string {
  return (
    docs
      .filter((d) => d.contents !== null)
      .map((d) => d.toString().trimEnd())
      .join("\n---\n") + "\n"
  );
}

function findDeploymentDoc(docs: Document[], deploymentName?: string): Document | undefined {
  for (const doc of docs) {
    if (doc.errors.length > 0) continue;
    if (doc.get("kind") !== "Deployment") continue;
    const name = doc.getIn(["metadata", "name"]);
    if (!deploymentName || name === deploymentName) return doc;
  }
  return undefined;
}

export function updateDeploymentReplicasYaml(
  manifestsYaml: string,
  delta: number,
  deploymentName?: string,
): string {
  const docs = parseAllDocuments(manifestsYaml);
  if (docs.some((d) => d.errors.length > 0)) return manifestsYaml;
  const target = findDeploymentDoc(docs, deploymentName);
  if (!target) return manifestsYaml;
  const currentRaw = target.getIn(["spec", "replicas"]);
  const current = typeof currentRaw === "number" && Number.isFinite(currentRaw) ? Math.floor(currentRaw) : 1;
  const next = Math.max(0, Math.min(6, current + delta));
  target.setIn(["spec", "replicas"], next);
  return serializeDocs(docs);
}

function bumpImageTag(image: string): string {
  const lastSlash = image.lastIndexOf("/");
  const colonIdx = image.indexOf(":", lastSlash + 1);
  if (colonIdx === -1) return `${image}:v2`;
  const repo = image.slice(0, colonIdx);
  const tag = image.slice(colonIdx + 1);
  if (!tag || tag === "latest") return `${repo}:v2`;

  const vMatch = /^v(\d+)$/.exec(tag);
  if (vMatch) {
    return `${repo}:v${Number(vMatch[1]) + 1}`;
  }

  const minorMatch = /^(\d+)\.(\d+)$/.exec(tag);
  if (minorMatch) {
    const major = Number(minorMatch[1]);
    const minor = Number(minorMatch[2]);
    return `${repo}:${major}.${minor + 2}`;
  }

  const semverMatch = /^(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (semverMatch) {
    const major = Number(semverMatch[1]);
    const minor = Number(semverMatch[2]);
    const patch = Number(semverMatch[3]);
    return `${repo}:${major}.${minor}.${patch + 1}`;
  }

  const trailingNum = /^(.*?)(\d+)$/.exec(tag);
  if (trailingNum) {
    return `${repo}:${trailingNum[1]}${Number(trailingNum[2]) + 1}`;
  }

  return `${repo}:${tag}-v2`;
}

export function updateDeploymentImageYaml(manifestsYaml: string, deploymentName?: string): string {
  const docs = parseAllDocuments(manifestsYaml);
  if (docs.some((d) => d.errors.length > 0)) return manifestsYaml;
  const target = findDeploymentDoc(docs, deploymentName);
  if (!target) return manifestsYaml;
  const currentImage = target.getIn(["spec", "template", "spec", "containers", 0, "image"]);
  if (typeof currentImage !== "string" || currentImage.trim() === "") return manifestsYaml;
  const nextImage = bumpImageTag(currentImage.trim());
  target.setIn(["spec", "template", "spec", "containers", 0, "image"], nextImage);
  return serializeDocs(docs);
}

export function toggleNodeDrainYaml(
  nodesYaml: string,
  nodeName?: string,
): { yaml: string; nodeName: string; unschedulable: boolean } | null {
  const docs = parseAllDocuments(nodesYaml);
  if (docs.some((d) => d.errors.length > 0)) return null;
  const nodeDocs = docs.filter((d) => d.get("kind") === "Node" && typeof d.getIn(["metadata", "name"]) === "string");
  if (nodeDocs.length === 0) return null;

  let target: Document | undefined;
  if (nodeName) {
    target = nodeDocs.find((d) => d.getIn(["metadata", "name"]) === nodeName);
  } else {
    target = nodeDocs.find((d) => Boolean(d.getIn(["spec", "unschedulable"]))) ?? nodeDocs[0];
  }
  if (!target) return null;

  const targetName = String(target.getIn(["metadata", "name"]));
  const currentlyUnschedulable = Boolean(target.getIn(["spec", "unschedulable"]));
  const nextUnschedulable = !currentlyUnschedulable;
  target.setIn(["spec", "unschedulable"], nextUnschedulable);

  return {
    yaml: serializeDocs(docs),
    nodeName: targetName,
    unschedulable: nextUnschedulable,
  };
}
