import type { L, Lang } from "@/lib/kyverno/types";

export type Mode = "learn" | "expert";
export type { L, Lang };

export type K8sSource = "manifests" | "nodes";

export interface K8sInput {
  manifests: string;
  nodes: string;
}

export type PodPhase = "Running" | "Pending" | "Terminating" | "ConfigError";

export type K8sItemStatus = "Healthy" | "Pending" | "Error" | "Terminating" | "Bound" | "Unbound" | "Active";

export interface K8sTaint {
  key: string;
  value?: string;
  effect: string;
}

export interface K8sNodeState {
  id: string;
  name: string;
  cpuCapacityM: number;
  memCapacityMi: number;
  cpuUsedM: number;
  memUsedMi: number;
  labels: Record<string, string>;
  taints: K8sTaint[];
  unschedulable: boolean;
  ready: boolean;
  pods: string[];
}

export interface K8sRefCheck {
  kind: "ConfigMap" | "Secret" | "PersistentVolumeClaim";
  name: string;
  resolved: boolean;
}

export interface K8sWorkloadItem {
  id: string;
  kind: string;
  name: string;
  namespace: string;
  labels: Record<string, string>;
  status: K8sItemStatus;
  phase?: PodPhase;
  reason?: string;
  detail?: L;
  nodeName?: string;
  images: string[];
  cpuRequestM?: number;
  memRequestMi?: number;
  replicas?: number;
  readyReplicas?: number;
  owners: { kind: string; name: string }[];
  selector?: Record<string, string>;
  endpoints?: string[];
  refs?: K8sRefCheck[];
  serviceAccountName?: string;
  ports?: { port: number; targetPort?: number | string }[];
  host?: string;
  path?: string;
  backendService?: string;
  rulesSummary?: L;
  generatedFromYaml?: boolean;
  sourceKind?: string;
  sourceName?: string;
}

export type K8sRelationType = "owner" | "selector" | "ingress" | "mount" | "netpol-allow" | "netpol-block" | "rbac";

export interface K8sRelation {
  fromId: string;
  toId: string;
  type: K8sRelationType;
}

/**
 * A single directed step in a simulated traffic or reconciliation trace.
 * Endpoint IDs (`from` / `to`) can be `"external:client"`, `"cp:apiserver"`,
 * `"cp:etcd"`, `"cp:controller"`, `"cp:scheduler"`, a Node ID `"node:<name>"`,
 * or a `K8sWorkloadItem.id`.
 */
export interface K8sFlowHop {
  from: string;
  to: string;
  label: L;
  status: "ok" | "blocked" | "error";
}

export type K8sEventComponent =
  | "apiserver"
  | "etcd"
  | "controller"
  | "scheduler"
  | "kubelet"
  | "kube-proxy"
  | "netpol"
  | "rbac";

export interface K8sEvent {
  id: string;
  timestamp: string;
  component: K8sEventComponent;
  type: "Normal" | "Warning";
  object: string;
  reason: string;
  message: L;
}

export interface TrafficTrace {
  kind: "reconcile" | "self-heal" | "http" | "pod-to-pod" | "rbac" | "drain";
  ok: boolean;
  summary: L;
  hops: K8sFlowHop[];
  events: K8sEvent[];
}

export interface K8sClusterStats {
  totalPods: number;
  runningPods: number;
  pendingPods: number;
  errorPods: number;
  readyNodes: number;
  totalNodes: number;
  servicesWithEndpoints: number;
  totalServices: number;
}

export interface K8sClusterState {
  nodes: K8sNodeState[];
  items: K8sWorkloadItem[];
  relations: K8sRelation[];
  events: K8sEvent[];
  warnings: L[];
  stats: K8sClusterStats;
}

export interface K8sEngineError {
  source: K8sSource;
  message: L;
  line?: number;
}

export type K8sEngineOutput = { ok: true; state: K8sClusterState } | { ok: false; errors: K8sEngineError[] };

export type K8sActionId =
  | "apply-trace"
  | "kill-pod"
  | "scale-up"
  | "scale-down"
  | "rolling-update"
  | "send-request"
  | "pod-traffic"
  | "drain-node"
  | "uncordon-node"
  | "check-rbac";

export interface K8sRbacQuery {
  serviceAccount: string;
  namespace: string;
  verb: string;
  resource: string;
}

export interface K8sPodTrafficQuery {
  fromPodPrefix: string;
  toService: string;
  namespace: string;
}

export interface K8sHttpQuery {
  host?: string;
  path: string;
  serviceFallback?: string;
}

export interface K8sLessonConcept {
  term: string;
  explain: L;
}

export interface K8sLessonStep {
  title: L;
  body: L;
  action?: K8sActionId;
  actionLabel?: L;
}

export interface K8sChallengeResult {
  passed: boolean;
  message: L;
}

export interface K8sLessonChallenge {
  goal: L;
  hint: L;
  verify: (state: K8sClusterState, lastTrace: TrafficTrace | null) => K8sChallengeResult;
  solutionManifests: string;
  solutionNodes?: string;
}

export interface K8sLesson {
  id: string;
  order: number;
  title: L;
  subtitle: L;
  overview: L;
  concepts: K8sLessonConcept[];
  steps: K8sLessonStep[];
  challenge: K8sLessonChallenge;
  initialManifests: string;
  initialNodes: string;
  actions: K8sActionId[];
  rbacCheck?: K8sRbacQuery;
  podTrafficCheck?: K8sPodTrafficQuery;
  httpCheck?: K8sHttpQuery;
}

export type Vec3 = [number, number, number];

export type K8sSlabKind = "control-plane" | "node" | "edge" | "cluster" | "unscheduled";

export interface K8sSlab {
  id: string;
  kind: K8sSlabKind;
  label: string;
  subtitle?: L;
  /** Center X in world space. */
  x: number;
  /** Center Z in world space. */
  z: number;
  /** Width along X. */
  w: number;
  /** Depth along Z. */
  d: number;
  /** Linked node name when `kind === "node"`. */
  nodeName?: string;
  unschedulable?: boolean;
  ready?: boolean;
}

export interface K8sBlockSlot {
  /** Entity / anchor ID: a `K8sWorkloadItem.id`, `"cp:*"`, or `"external:client"`. */
  id: string;
  /** ID of the `K8sSlab` this block sits on. */
  slabId: string;
  label: string;
  kind: string;
  x: number;
  y: number;
  z: number;
  w?: number;
  h?: number;
  d?: number;
  /** 0-1 normalized position across the scene width for scan/wave animations. */
  frac?: number;
  component?: K8sEventComponent;
}

export interface K8sSceneLayout {
  slabs: K8sSlab[];
  controlPlaneBlocks: K8sBlockSlot[];
  slots: K8sBlockSlot[];
  /** Named 3D anchor coordinates for relation arcs and animated `K8sFlowHop` packets. */
  anchors: Record<string, Vec3>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
