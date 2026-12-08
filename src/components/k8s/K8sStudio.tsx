import { ClientOnly } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  KeyRound,
  Lightbulb,
  Minus,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PauseCircle,
  Play,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  ShieldCheck,
  Skull,
  Wand2,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, Segmented } from "@/components/studio/parts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { makeT, type DictKey } from "@/lib/i18n";
import {
  evaluateRbac,
  simulateCluster,
  simulateHttpRequest,
  simulateKillPod,
  simulatePodTraffic,
  toggleNodeDrainYaml,
  traceApplyLifecycle,
  updateDeploymentImageYaml,
  updateDeploymentReplicasYaml,
} from "@/lib/k8s/engine";
import { K8S_LESSONS } from "@/lib/k8s/lessons";
import type {
  K8sActionId,
  K8sClusterState,
  K8sEngineError,
  K8sEvent,
  K8sEventComponent,
  K8sInput,
  K8sItemStatus,
  K8sLesson,
  K8sNodeState,
  K8sPodTrafficQuery,
  K8sRbacQuery,
  K8sSource,
  K8sWorkloadItem,
  L,
  Lang,
  Mode,
  TrafficTrace,
} from "@/lib/k8s/types";
import { cn } from "@/lib/utils";

const K8sScene = lazy(() => import("@/components/scene/K8sScene"));
const YamlEditor = lazy(() => import("@/components/studio/YamlEditor"));

const STORAGE_KEY = "k8s-studio-completed-v1";
const SOURCES: K8sSource[] = ["manifests", "nodes"];
const ALL_ACTIONS: K8sActionId[] = [
  "apply-trace",
  "kill-pod",
  "scale-up",
  "scale-down",
  "rolling-update",
  "send-request",
  "pod-traffic",
  "drain-node",
  "uncordon-node",
  "check-rbac",
];

const CP_INFO: Record<string, { title: string; role: L }> = {
  "cp:apiserver": {
    title: "API Server",
    role: {
      vi: "Cổng tiếp nhận mọi lệnh kubectl/API, xác thực, kiểm tra RBAC và ghi trạng thái vào etcd.",
      en: "Entry point for all kubectl/API requests; handles authentication, RBAC checks, and writes state to etcd.",
    },
  },
  "cp:etcd": {
    title: "etcd",
    role: {
      vi: "Kho lưu trữ key-value phân tán giữ toàn bộ trạng thái mong muốn và thực tế của cluster.",
      en: "Distributed key-value store holding the cluster's desired and observed state.",
    },
  },
  "cp:controller": {
    title: "Controller Manager",
    role: {
      vi: "Theo dõi chênh lệch giữa trạng thái mong muốn và thực tế, tự tạo hoặc xóa ReplicaSet và Pod.",
      en: "Watches desired vs. actual state and reconciles ReplicaSets and Pods automatically.",
    },
  },
  "cp:scheduler": {
    title: "Scheduler",
    role: {
      vi: "Chọn Node phù hợp cho Pod mới theo CPU/RAM requests, nodeSelector và taint/toleration.",
      en: "Places new Pods onto eligible Worker Nodes based on CPU/RAM requests, nodeSelector, and taints/tolerations.",
    },
  },
};

const COMPONENT_BADGE: Record<K8sEventComponent, string> = {
  apiserver: "bg-primary/12 text-primary",
  etcd: "bg-generate/12 text-generate",
  controller: "bg-mutate/12 text-mutate",
  scheduler: "bg-verify/15 text-verify",
  kubelet: "bg-allow/12 text-allow",
  "kube-proxy": "bg-mutate/12 text-mutate",
  netpol: "bg-audit/20 text-audit-ink",
  rbac: "bg-generate/12 text-generate",
};

const STATUS_STYLE: Record<K8sItemStatus, { dot: string; badge: string }> = {
  Healthy: { dot: "bg-allow", badge: "bg-allow/12 text-allow" },
  Bound: { dot: "bg-allow", badge: "bg-allow/12 text-allow" },
  Active: { dot: "bg-mutate", badge: "bg-mutate/12 text-mutate" },
  Pending: { dot: "bg-audit", badge: "bg-audit/20 text-audit-ink" },
  Unbound: { dot: "bg-audit", badge: "bg-audit/20 text-audit-ink" },
  Error: { dot: "bg-block", badge: "bg-block/12 text-block" },
  Terminating: { dot: "bg-idle", badge: "bg-muted text-muted-foreground" },
};

function safeSimulate(input: K8sInput) {
  try {
    return simulateCluster(input);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    return {
      ok: false as const,
      errors: [{ source: "manifests" as const, message: { vi: text, en: text } }],
    };
  }
}

function defaultSelectedId(state: K8sClusterState | null): string | null {
  if (!state) return null;
  const issue = state.items.find((it) => it.status === "Error" || it.status === "Pending" || it.status === "Unbound");
  if (issue) return issue.id;
  const pod = state.items.find((it) => it.kind === "Pod");
  if (pod) return pod.id;
  return state.items[0]?.id ?? state.nodes[0]?.id ?? null;
}

function formatEndpointLabel(endpointId: string, state: K8sClusterState | null): string {
  if (endpointId === "external:client") return "Client";
  const cp = CP_INFO[endpointId];
  if (cp) return cp.title;
  if (endpointId.startsWith("node:")) return `Node/${endpointId.slice(5)}`;
  const item = state?.items.find((it) => it.id === endpointId);
  if (item) return `${item.kind}/${item.name}`;
  const parts = endpointId.split(":");
  if (parts.length === 3) return `${parts[0]}/${parts[2]}`;
  return endpointId;
}

function buildHopChain(trace: TrafficTrace, state: K8sClusterState | null) {
  const nodes: { id: string; label: string; edgeStatus?: "ok" | "blocked" | "error"; hopLabel?: L }[] = [];
  for (let i = 0; i < trace.hops.length; i++) {
    const hop = trace.hops[i];
    if (!hop) continue;
    if (i === 0 || nodes[nodes.length - 1]?.id !== hop.from) {
      nodes.push({ id: hop.from, label: formatEndpointLabel(hop.from, state) });
    }
    nodes.push({
      id: hop.to,
      label: formatEndpointLabel(hop.to, state),
      edgeStatus: hop.status,
      hopLabel: hop.label,
    });
  }
  return nodes;
}

function actionIcon(action: K8sActionId) {
  switch (action) {
    case "apply-trace":
      return <Activity />;
    case "kill-pod":
      return <Skull />;
    case "scale-up":
      return <Plus />;
    case "scale-down":
      return <Minus />;
    case "rolling-update":
      return <RefreshCw />;
    case "send-request":
      return <Send />;
    case "pod-traffic":
      return <Network />;
    case "drain-node":
      return <PauseCircle />;
    case "uncordon-node":
      return <PlayCircle />;
    case "check-rbac":
      return <KeyRound />;
  }
}

function resolveTargetDeployment(state: K8sClusterState | null, selectedId: string | null): string | undefined {
  if (!state || !selectedId) return undefined;
  const item = state.items.find((it) => it.id === selectedId);
  if (!item) return undefined;
  if (item.kind === "Deployment") return item.name;
  if (item.sourceKind === "Deployment" && item.sourceName) return item.sourceName;
  const owner = item.owners.find((o) => o.kind === "Deployment");
  return owner?.name;
}

function inferPodTrafficQuery(state: K8sClusterState): K8sPodTrafficQuery | null {
  const svc = state.items.find((it) => it.kind === "Service");
  if (!svc) return null;
  const runningPods = state.items.filter((it) => it.kind === "Pod" && it.phase === "Running");
  const endpointSet = new Set(svc.endpoints ?? []);
  const sourcePod = runningPods.find((p) => !endpointSet.has(p.name) && !endpointSet.has(p.id)) ?? runningPods[0];
  if (!sourcePod) return null;
  return {
    fromPodPrefix: sourcePod.sourceName ?? sourcePod.name,
    toService: svc.name,
    namespace: svc.namespace || "default",
  };
}

function inferRbacQuery(state: K8sClusterState): K8sRbacQuery {
  const sa = state.items.find((it) => it.kind === "ServiceAccount");
  return {
    serviceAccount: sa?.name ?? "default",
    namespace: sa?.namespace || "default",
    verb: "get",
    resource: "pods",
  };
}

export interface K8sStudioProps {
  lang: Lang;
  mode: Mode;
  onOpenInKyverno: (manifestsYaml: string) => void;
}

export function K8sStudio({ lang, mode, onOpenInKyverno }: K8sStudioProps) {
  const t = useMemo(() => makeT(lang), [lang]);
  const learn = mode === "learn";
  const firstLesson = K8S_LESSONS[0];
  const initialInput: K8sInput = {
    manifests: firstLesson?.initialManifests ?? "",
    nodes: firstLesson?.initialNodes ?? "",
  };

  const [lessonId, setLessonId] = useState<string>(firstLesson?.id ?? "");
  const [drafts, setDrafts] = useState<K8sInput>(initialInput);
  const [applied, setApplied] = useState<K8sInput>(initialInput);
  const [clusterState, setClusterState] = useState<K8sClusterState | null>(() => {
    const out = safeSimulate(initialInput);
    return out.ok ? out.state : null;
  });
  const [errors, setErrors] = useState<K8sEngineError[]>(() => {
    const out = safeSimulate(initialInput);
    return out.ok ? [] : out.errors;
  });
  const [revision, setRevision] = useState(0);
  const [editorTab, setEditorTab] = useState<K8sSource>("manifests");
  const [editorOpen, setEditorOpen] = useState(true);
  const [editorWidth, setEditorWidth] = useState(42);
  const [selectedId, setSelectedId] = useState<string | null>(() => defaultSelectedId(clusterState));
  const [reveal, setReveal] = useState<{
    resource: { kind: string; name: string; namespace: string };
    request: number;
  } | null>(null);
  const [activeTrace, setActiveTrace] = useState<TrafficTrace | null>(null);
  const [traceRevision, setTraceRevision] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const [fitRequest, setFitRequest] = useState(0);
  const [bottomTab, setBottomTab] = useState<"resources" | "events">("resources");
  const [conceptsOpen, setConceptsOpen] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);

  const latest = useRef(drafts);
  latest.current = drafts;

  const lesson: K8sLesson | undefined = useMemo(
    () => K8S_LESSONS.find((item) => item.id === lessonId) ?? K8S_LESSONS[0],
    [lessonId],
  );

  // SSR-safe localStorage hydration
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setCompletedIds(parsed.filter((v): v is string => typeof v === "string"));
        }
      }
    } catch {
      // Ignore storage errors (private mode / SSR / quota)
    }
    setStorageReady(true);
  }, []);

  const challengeResult = useMemo(() => {
    if (!clusterState || !lesson) return null;
    return lesson.challenge.verify(clusterState, activeTrace);
  }, [clusterState, lesson, activeTrace]);

  // Persist completion when challenge passes
  useEffect(() => {
    if (!storageReady || !lesson || !challengeResult?.passed) return;
    setCompletedIds((prev) => {
      if (prev.includes(lesson.id)) return prev;
      const next = [...prev, lesson.id];
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write failure
      }
      return next;
    });
  }, [storageReady, lesson, challengeResult?.passed]);

  const apply = useCallback((next: K8sInput, opts?: { clearTrace?: boolean }): K8sClusterState | null => {
    const out = safeSimulate(next);
    if (!out.ok) {
      setErrors(out.errors);
      return null;
    }
    setErrors([]);
    setApplied(next);
    setClusterState(out.state);
    setRevision((r) => r + 1);
    if (opts?.clearTrace) {
      setActiveTrace(null);
    }
    setSelectedId((prev) => {
      if (!prev) return defaultSelectedId(out.state);
      const exists =
        out.state.items.some((it) => it.id === prev) ||
        out.state.nodes.some((n) => n.id === prev) ||
        Boolean(CP_INFO[prev]);
      return exists ? prev : defaultSelectedId(out.state);
    });
    return out.state;
  }, []);

  const pushTrace = useCallback((trace: TrafficTrace) => {
    setActiveTrace(trace);
    setTraceRevision((v) => v + 1);
  }, []);

  const switchLesson = useCallback(
    (nextLesson: K8sLesson) => {
      setLessonId(nextLesson.id);
      const nextInput: K8sInput = {
        manifests: nextLesson.initialManifests,
        nodes: nextLesson.initialNodes,
      };
      setDrafts(nextInput);
      setHintOpen(false);
      setConceptsOpen(false);
      setEditorTab("manifests");
      const nextState = apply(nextInput, { clearTrace: true });
      setSelectedId(defaultSelectedId(nextState));
      setFitRequest((v) => v + 1);
    },
    [apply],
  );

  const resetScenario = useCallback(() => {
    if (!lesson) return;
    const nextInput: K8sInput = {
      manifests: lesson.initialManifests,
      nodes: lesson.initialNodes,
    };
    setDrafts(nextInput);
    setHintOpen(false);
    const nextState = apply(nextInput, { clearTrace: true });
    setSelectedId(defaultSelectedId(nextState));
    setFitRequest((v) => v + 1);
  }, [lesson, apply]);

  const applySolution = useCallback(() => {
    if (!lesson) return;
    const nextInput: K8sInput = {
      manifests: lesson.challenge.solutionManifests,
      nodes: lesson.challenge.solutionNodes ?? lesson.initialNodes,
    };
    setDrafts(nextInput);
    const nextState = apply(nextInput, { clearTrace: true });
    if (!nextState) return;
    if (lesson.httpCheck) {
      pushTrace(simulateHttpRequest(nextState, lesson.httpCheck));
    } else if (lesson.podTrafficCheck) {
      pushTrace(simulatePodTraffic(nextState, lesson.podTrafficCheck));
    } else {
      pushTrace(traceApplyLifecycle(nextState));
    }
  }, [lesson, apply, pushTrace]);

  const handleSelect = useCallback(
    (id: string) => {
      setSelectedId(id);
      setFocusRequest((v) => v + 1);
      if (!clusterState) return;
      const node = clusterState.nodes.find((n) => n.id === id);
      if (node) {
        setEditorTab("nodes");
        setEditorOpen(true);
        setReveal((prev) => ({
          resource: { kind: "Node", name: node.name, namespace: "" },
          request: (prev?.request ?? 0) + 1,
        }));
        return;
      }
      const item = clusterState.items.find((it) => it.id === id);
      if (item) {
        const targetKind = item.sourceKind ?? item.kind;
        const targetName = item.sourceName ?? item.name;
        setEditorTab("manifests");
        setEditorOpen(true);
        setReveal((prev) => ({
          resource: { kind: targetKind, name: targetName, namespace: item.namespace },
          request: (prev?.request ?? 0) + 1,
        }));
      }
    },
    [clusterState],
  );

  const runAction = useCallback(
    (action: K8sActionId) => {
      const currentInput = latest.current;
      const dirtyNow = SOURCES.some((s) => currentInput[s] !== applied[s]);

      if (action === "apply-trace") {
        const nextState = dirtyNow ? apply(currentInput) : clusterState;
        if (nextState) pushTrace(traceApplyLifecycle(nextState));
        return;
      }

      if (action === "scale-up" || action === "scale-down") {
        const deployName = resolveTargetDeployment(clusterState, selectedId);
        const nextManifests = updateDeploymentReplicasYaml(
          currentInput.manifests,
          action === "scale-up" ? 1 : -1,
          deployName,
        );
        const nextInput: K8sInput = { ...currentInput, manifests: nextManifests };
        setDrafts(nextInput);
        setEditorTab("manifests");
        const nextState = apply(nextInput);
        if (nextState) pushTrace(traceApplyLifecycle(nextState));
        return;
      }

      if (action === "rolling-update") {
        const deployName = resolveTargetDeployment(clusterState, selectedId);
        const nextManifests = updateDeploymentImageYaml(currentInput.manifests, deployName);
        const nextInput: K8sInput = { ...currentInput, manifests: nextManifests };
        setDrafts(nextInput);
        setEditorTab("manifests");
        const nextState = apply(nextInput);
        if (nextState) pushTrace(traceApplyLifecycle(nextState));
        return;
      }

      if (action === "drain-node" || action === "uncordon-node") {
        if (!clusterState) return;
        const wantCordoned = action === "uncordon-node";
        const selectedNode = clusterState.nodes.find((n) => n.id === selectedId);
        const candidate =
          selectedNode && selectedNode.unschedulable === wantCordoned
            ? selectedNode
            : clusterState.nodes.find((n) => n.unschedulable === wantCordoned && (!wantCordoned ? n.pods.length > 0 : true)) ??
              clusterState.nodes.find((n) => n.unschedulable === wantCordoned);
        if (!candidate) return;
        const toggled = toggleNodeDrainYaml(currentInput.nodes, candidate.name);
        if (!toggled) return;
        const nextInput: K8sInput = { ...currentInput, nodes: toggled.yaml };
        setDrafts(nextInput);
        setEditorTab("nodes");
        const nextState = apply(nextInput);
        if (!nextState) return;
        if (toggled.unschedulable) {
          const otherNode = nextState.nodes.find((n) => n.name !== toggled.nodeName && !n.unschedulable);
          const timestamp = new Date().toISOString().slice(11, 19);
          const hops: TrafficTrace["hops"] = [
            {
              from: "external:client",
              to: "cp:apiserver",
              label: { vi: `Cordon & drain Node ${toggled.nodeName}`, en: `Cordon & drain Node ${toggled.nodeName}` },
              status: "ok",
            },
            {
              from: "cp:apiserver",
              to: `node:${toggled.nodeName}`,
              label: { vi: "Đánh dấu unschedulable và di dời Pod", en: "Mark unschedulable and evict Pods" },
              status: "ok",
            },
          ];
          if (otherNode) {
            hops.push({
              from: "cp:scheduler",
              to: `node:${otherNode.name}`,
              label: { vi: `Lập lịch lại Pod sang ${otherNode.name}`, en: `Reschedule Pods onto ${otherNode.name}` },
              status: "ok",
            });
          }
          pushTrace({
            kind: "drain",
            ok: nextState.stats.pendingPods === 0,
            summary: {
              vi:
                nextState.stats.pendingPods === 0
                  ? `Đã drain Node ${toggled.nodeName} (Cordoned) và chuyển Pod sang Node còn lại.`
                  : `Đã drain Node ${toggled.nodeName} (Cordoned); hiện có ${nextState.stats.pendingPods} Pod Pending chưa tìm được Node phù hợp.`,
              en:
                nextState.stats.pendingPods === 0
                  ? `Drained Node ${toggled.nodeName} (Cordoned) and rescheduled Pods onto remaining Nodes.`
                  : `Drained Node ${toggled.nodeName} (Cordoned); ${nextState.stats.pendingPods} Pod(s) are Pending with no eligible Node.`,
            },
            hops,
            events: [
              {
                id: `drain-${toggled.nodeName}-${Date.now()}`,
                timestamp,
                component: "controller",
                type: nextState.stats.pendingPods > 0 ? "Warning" : "Normal",
                object: `Node/${toggled.nodeName}`,
                reason: "NodeNotSchedulable",
                message: {
                  vi: `Node ${toggled.nodeName} chuyển sang trạng thái Cordoned (unschedulable: true).`,
                  en: `Node ${toggled.nodeName} marked Cordoned (unschedulable: true).`,
                },
              },
            ],
          });
        } else {
          pushTrace(traceApplyLifecycle(nextState));
        }
        return;
      }

      const activeState = dirtyNow ? apply(currentInput) : clusterState;
      if (!activeState) return;

      if (action === "kill-pod") {
        const selectedPod = activeState.items.find((it) => it.id === selectedId && it.kind === "Pod");
        const { trace } = simulateKillPod(activeState, selectedPod?.id);
        pushTrace(trace);
        return;
      }

      if (action === "send-request") {
        pushTrace(simulateHttpRequest(activeState, lesson?.httpCheck));
        return;
      }

      if (action === "pod-traffic") {
        const query = lesson?.podTrafficCheck ?? inferPodTrafficQuery(activeState);
        if (query) pushTrace(simulatePodTraffic(activeState, query));
        return;
      }

      if (action === "check-rbac") {
        const query = lesson?.rbacCheck ?? inferRbacQuery(activeState);
        pushTrace(evaluateRbac(activeState, query));
      }
    },
    [applied, apply, clusterState, lesson, pushTrace, selectedId],
  );

  const dirty = SOURCES.some((s) => drafts[s] !== applied[s]);
  const stats = clusterState?.stats;
  const visibleActions = learn ? (lesson?.actions ?? []) : ALL_ACTIONS;
  const hasSchedulableNode = (clusterState?.nodes ?? []).some((n) => !n.unschedulable);
  const hasCordonedNode = (clusterState?.nodes ?? []).some((n) => n.unschedulable);

  const selectedItem: K8sWorkloadItem | null = useMemo(
    () => clusterState?.items.find((it) => it.id === selectedId) ?? null,
    [clusterState, selectedId],
  );
  const selectedNode: K8sNodeState | null = useMemo(
    () => clusterState?.nodes.find((n) => n.id === selectedId) ?? null,
    [clusterState, selectedId],
  );
  const selectedCp = selectedId ? CP_INFO[selectedId] ?? null : null;

  const combinedEvents = useMemo(() => {
    const list: { event: K8sEvent; fromTrace: boolean }[] = [];
    const seen = new Set<string>();
    for (const ev of activeTrace?.events ?? []) {
      const key = `trace:${ev.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({ event: ev, fromTrace: true });
      }
    }
    for (const ev of clusterState?.events ?? []) {
      const key = `cluster:${ev.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({ event: ev, fromTrace: false });
      }
    }
    return list;
  }, [activeTrace, clusterState]);

  const hopChain = useMemo(
    () => (activeTrace ? buildHopChain(activeTrace, clusterState) : []),
    [activeTrace, clusterState],
  );

  const isActionDisabled = (action: K8sActionId): boolean => {
    if (!clusterState) return true;
    if (action === "drain-node") return !hasSchedulableNode;
    if (action === "uncordon-node") return !hasCordonedNode;
    if (action === "kill-pod") return clusterState.stats.runningPods === 0;
    return false;
  };

  return (
    <div className="mx-auto max-w-[1900px] space-y-4 px-4 py-4">
      {/* ---------- Learn mode: 6-lesson horizontal stepper ---------- */}
      {learn && (
        <nav aria-label={t("k8sLessonsAria")} className="flex items-center gap-3 rounded-lg border bg-card p-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pb-0.5">
            {K8S_LESSONS.map((item) => {
              const active = item.id === lesson?.id;
              const done = completedIds.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "step" : undefined}
                  onClick={() => switchLesson(item)}
                  className={cn(
                    "flex shrink-0 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-left text-xs transition-colors",
                    active
                      ? "border-primary bg-accent text-accent-foreground shadow-xs"
                      : "border-transparent bg-secondary/70 text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                >
                  {done ? (
                    <CheckCircle2 className="size-3.5 shrink-0 text-allow" aria-hidden />
                  ) : (
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold",
                        active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                      )}
                    >
                      {item.order}
                    </span>
                  )}
                  <span className="max-w-[200px] truncate font-medium">{item.title[lang]}</span>
                </button>
              );
            })}
          </div>
          <span className="shrink-0 whitespace-nowrap border-l pl-3 font-mono text-xs text-muted-foreground">
            {t("k8sProgress")}: {completedIds.length}/{K8S_LESSONS.length}
          </span>
        </nav>
      )}

      {/* ---------- Main 2-column studio layout ---------- */}
      <main
        style={{ "--editor-width": editorOpen ? `${editorWidth}%` : "3.5rem" } as React.CSSProperties}
        className="grid gap-4 motion-safe:transition-[grid-template-columns] motion-safe:duration-300 motion-safe:ease-out lg:grid-cols-[var(--editor-width)_minmax(0,1fr)]"
      >
        {/* ---------- Left column: lesson guide (learn) + YAML editor ---------- */}
        <div className="min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start">
          <div className="flex items-center gap-2 rounded-lg border bg-card p-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setEditorOpen((open) => !open)}
              aria-expanded={editorOpen}
              aria-controls="k8s-editor-content"
              aria-label={editorOpen ? t("k8sCollapseEditor") : t("k8sOpenEditor")}
            >
              {editorOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
            </Button>
            {editorOpen && (
              <label className="hidden min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground lg:flex">
                <span>{t("k8sWidth")}</span>
                <input
                  aria-label={t("k8sEditorWidthAria")}
                  type="range"
                  min="25"
                  max="60"
                  value={editorWidth}
                  onChange={(e) => setEditorWidth(Number(e.target.value))}
                  className="w-full"
                />
                <button type="button" className="cursor-pointer underline" onClick={() => setEditorWidth(42)}>
                  {t("k8sReset")}
                </button>
              </label>
            )}
          </div>

          <div id="k8s-editor-content" className={editorOpen ? "space-y-3" : "hidden"}>
            {/* Learn mode: Lesson Guide & Challenge */}
            {learn && lesson && (
              <section className="space-y-3 rounded-lg border border-primary/25 bg-card p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] font-medium text-primary">
                      {lang === "vi" ? `Bài ${lesson.order}/${K8S_LESSONS.length}` : `Lesson ${lesson.order}/${K8S_LESSONS.length}`}
                    </p>
                    <h2 className="font-display text-sm font-semibold tracking-tight">{lesson.title[lang]}</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">{lesson.overview[lang]}</p>
                  </div>
                </div>

                {/* Collapsible Concepts glossary */}
                {lesson.concepts.length > 0 && (
                  <div className="rounded-md border bg-muted/50">
                    <button
                      type="button"
                      onClick={() => setConceptsOpen((open) => !open)}
                      aria-expanded={conceptsOpen}
                      className="flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium text-foreground"
                    >
                      {conceptsOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                      <BookOpen className="size-3.5 text-primary" aria-hidden />
                      <span>{t("k8sConcepts")}</span>
                      <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                        {lesson.concepts.length}
                      </span>
                    </button>
                    {conceptsOpen && (
                      <dl className="space-y-1.5 border-t px-2.5 py-2 text-xs">
                        {lesson.concepts.map((c) => (
                          <div key={c.term}>
                            <dt className="inline font-mono font-semibold text-foreground">{c.term}: </dt>
                            <dd className="inline text-muted-foreground">{c.explain[lang]}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}

                {/* Step-by-step interactive list */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    {t("k8sSteps")}
                  </p>
                  <ol className="space-y-1.5">
                    {lesson.steps.map((step, idx) => (
                      <li key={idx} className="rounded-md border bg-background/60 px-2.5 py-1.5 text-xs">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-foreground">
                              <span className="mr-1 font-mono text-primary">{idx + 1}.</span>
                              {step.title[lang]}
                            </p>
                            <p className="mt-0.5 text-muted-foreground">{step.body[lang]}</p>
                          </div>
                          {step.action && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 shrink-0 px-2 text-xs"
                              disabled={isActionDisabled(step.action)}
                              onClick={() => runAction(step.action!)}
                            >
                              {actionIcon(step.action)}
                              {step.actionLabel ? step.actionLabel[lang] : t(`k8sAct_${step.action}` as DictKey)}
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>

                {/* Challenge verification box */}
                <div
                  data-testid="k8s-challenge"
                  className={cn(
                    "space-y-2 rounded-md border p-2.5 text-xs",
                    challengeResult?.passed
                      ? "border-allow/40 bg-allow/10"
                      : "border-primary/25 bg-accent/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display font-semibold text-foreground">{t("k8sChallenge")}</span>
                    <span
                      data-testid="k8s-challenge-badge"
                      className={cn(
                        "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] font-medium",
                        challengeResult?.passed
                          ? "bg-allow/20 text-allow"
                          : "bg-audit/20 text-audit-ink",
                      )}
                    >
                      {challengeResult?.passed ? (
                        <CheckCircle2 className="size-3" aria-hidden />
                      ) : (
                        <Circle className="size-3" aria-hidden />
                      )}
                      {challengeResult?.passed ? t("k8sPassed") : t("k8sNotPassed")}
                    </span>
                  </div>
                  <p className="text-foreground">{lesson.challenge.goal[lang]}</p>
                  {challengeResult && (
                    <p
                      className={cn(
                        "font-medium",
                        challengeResult.passed ? "text-allow" : "text-muted-foreground",
                      )}
                    >
                      {challengeResult.message[lang]}
                    </p>
                  )}
                  {hintOpen && (
                    <p className="rounded-sm border border-audit/40 bg-card px-2 py-1.5 text-muted-foreground">
                      {lesson.challenge.hint[lang]}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setHintOpen((open) => !open)}
                    >
                      <Lightbulb />
                      {hintOpen ? t("k8sHideHint") : t("k8sHint")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={applySolution}
                    >
                      <Wand2 />
                      {t("k8sApplySolution")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={resetScenario}
                    >
                      <RotateCcw />
                      {t("k8sResetScenario")}
                    </Button>
                  </div>
                </div>
              </section>
            )}

            {/* YAML Editor card */}
            <section className="overflow-hidden rounded-lg border bg-card">
              <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                <Segmented<K8sSource>
                  label={t("editorAria")}
                  value={editorTab}
                  onChange={setEditorTab}
                  options={SOURCES.map((s) => ({ value: s, label: t(`k8sTab_${s}`) }))}
                />
                <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5">
                  {!learn && (
                    <Select
                      value={lesson?.id ?? ""}
                      onValueChange={(id) => {
                        const found = K8S_LESSONS.find((l) => l.id === id);
                        if (found) switchLesson(found);
                      }}
                    >
                      <SelectTrigger aria-label={t("k8sPreset")} className="h-8 w-[200px] max-w-full text-xs">
                        <SelectValue placeholder={t("k8sPreset")} />
                      </SelectTrigger>
                      <SelectContent>
                        {K8S_LESSONS.map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {item.order}. {item.title[lang]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => onOpenInKyverno(applied.manifests)}
                  >
                    <ShieldCheck />
                    {t("k8sTryKyverno")}
                  </Button>
                  <Button size="sm" className="h-8 text-xs" onClick={() => apply(latest.current)}>
                    <Play />
                    {t("save")}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b bg-muted px-3 py-1.5 text-xs">
                <p className="truncate text-muted-foreground">
                  {learn ? t(`k8sHint_${editorTab}`) : `${editorTab}.yaml`}
                </p>
                <p
                  data-testid="k8s-save-state"
                  className={cn("shrink-0 font-medium", dirty ? "text-audit-ink" : "text-allow")}
                >
                  {dirty ? t("unsaved") : t("applied")}
                </p>
              </div>

              <div
                className={cn(
                  "h-[400px]",
                  learn ? "lg:h-[calc(100vh-28rem)]" : "lg:h-[calc(100vh-13rem)]",
                  "lg:min-h-[340px]",
                )}
              >
                <ClientOnly fallback={null}>
                  <Suspense fallback={<p className="p-3 text-sm text-muted-foreground">{t("loadingEditor")}</p>}>
                    <YamlEditor
                      key={editorTab}
                      reveal={
                        reveal &&
                        ((editorTab === "nodes" && reveal.resource.kind === "Node") ||
                          (editorTab === "manifests" && reveal.resource.kind !== "Node"))
                          ? reveal
                          : null
                      }
                      label={t(`k8sTab_${editorTab}`)}
                      value={drafts[editorTab]}
                      onChange={(value) => setDrafts((d) => ({ ...d, [editorTab]: value }))}
                      onSave={() => apply(latest.current)}
                    />
                  </Suspense>
                </ClientOnly>
              </div>

              {errors.length > 0 && (
                <div role="alert" className="border-t border-block/40 bg-block/10 px-3 py-2 text-xs">
                  <p className="font-medium text-block">{t("errTitle")}</p>
                  <ul className="mt-1 space-y-0.5">
                    {errors.map((e, i) => (
                      <li key={i} className="font-mono">
                        {t(`k8sTab_${e.source}`)}
                        {e.line ? ` (${t("line")} ${e.line})` : ""}: {e.message[lang]}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        </div>

        {/* ---------- Right column: health bar + trace + 3D + inspector/events ---------- */}
        <div className="min-w-0 space-y-4">
          {/* Cluster Health Summary Bar + Quick Actions */}
          <section className="space-y-3 rounded-lg border bg-card p-3" data-testid="k8s-health">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <HealthStat
                dot="bg-allow"
                value={stats ? `${stats.runningPods}/${stats.totalPods}` : "–"}
                label={t("k8sPodsRunning")}
              />
              <HealthStat
                dot="bg-audit"
                value={stats ? String(stats.pendingPods) : "–"}
                label={t("k8sPodsPending")}
                tone={stats && stats.pendingPods > 0 ? "text-audit-ink" : undefined}
              />
              <HealthStat
                dot="bg-block"
                value={stats ? String(stats.errorPods) : "–"}
                label={t("k8sPodsError")}
                tone={stats && stats.errorPods > 0 ? "text-block" : undefined}
              />
              <HealthStat
                dot="bg-primary"
                value={stats ? `${stats.readyNodes}/${stats.totalNodes}` : "–"}
                label={t("k8sNodesReady")}
              />
              <HealthStat
                dot="bg-mutate"
                value={stats ? `${stats.servicesWithEndpoints}/${stats.totalServices}` : "–"}
                label={t("k8sServicesReady")}
              />
            </div>

            {visibleActions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t pt-2.5" aria-label={t("k8sQuickActions")}>
                {visibleActions.map((act) => (
                  <Button
                    key={act}
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={isActionDisabled(act)}
                    onClick={() => runAction(act)}
                  >
                    {actionIcon(act)}
                    {t(`k8sAct_${act}` as DictKey)}
                  </Button>
                ))}
              </div>
            )}
          </section>

          {/* Active Trace Banner */}
          {activeTrace && (
            <section
              data-testid="k8s-trace-banner"
              className={cn(
                "space-y-2 rounded-lg border p-3 text-xs",
                activeTrace.ok ? "border-allow/40 bg-allow/8" : "border-block/40 bg-block/8",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "rounded-sm px-1.5 py-0.5 text-[11px] font-semibold",
                      activeTrace.ok ? "bg-allow/20 text-allow" : "bg-block/20 text-block",
                    )}
                  >
                    {activeTrace.ok ? t("k8sTraceOk") : t("k8sTraceBlocked")}
                  </span>
                  <p className="font-medium text-foreground">{activeTrace.summary[lang]}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTrace(null)}
                  aria-label={t("k8sTraceClear")}
                  className="shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              {hopChain.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                  {hopChain.map((node, idx) => (
                    <span key={`${node.id}-${idx}`} className="inline-flex items-center gap-1">
                      {idx > 0 && (
                        <ArrowRight
                          className={cn(
                            "size-3 shrink-0",
                            node.edgeStatus === "ok" ? "text-allow" : "text-block",
                          )}
                          aria-hidden
                        />
                      )}
                      <span
                        title={node.hopLabel ? node.hopLabel[lang] : undefined}
                        className={cn(
                          "rounded-sm border px-1.5 py-0.5",
                          node.edgeStatus === "blocked" || node.edgeStatus === "error"
                            ? "border-block/40 bg-block/12 text-block"
                            : "border-border bg-card text-foreground",
                        )}
                      >
                        {node.label}
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 3D Cluster Panel */}
          <Panel
            title={t("k8sCluster3d")}
            actions={
              <Button variant="outline" size="sm" onClick={() => setFitRequest((v) => v + 1)}>
                <RotateCcw />
                {t("k8sFitView")}
              </Button>
            }
          >
            <div className="relative h-[320px] bg-scene sm:h-[440px]">
              {clusterState && (
                <ClientOnly fallback={null}>
                  <Suspense
                    fallback={
                      <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
                        {t("loadingScene")}
                      </p>
                    }
                  >
                    <K8sScene
                      state={clusterState}
                      revision={revision}
                      selectedId={selectedId}
                      onSelect={handleSelect}
                      activeTrace={activeTrace}
                      traceRevision={traceRevision}
                      focusRequest={focusRequest}
                      fitRequest={fitRequest}
                      lang={lang}
                    />
                  </Suspense>
                </ClientOnly>
              )}
            </div>
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">{t("k8sSceneHint")}</p>
            <ul aria-label={t("legend")} className="flex flex-wrap gap-x-4 gap-y-1 border-t px-3 py-2">
              {(
                [
                  { dot: "bg-allow", key: "k8sLgRunning" },
                  { dot: "bg-audit", key: "k8sLgPending" },
                  { dot: "bg-block", key: "k8sLgError" },
                  { dot: "bg-mutate", key: "k8sLgService" },
                  { dot: "bg-generate", key: "k8sLgIngress" },
                  { dot: "bg-verify", key: "k8sLgConfig" },
                ] satisfies { dot: string; key: DictKey }[]
              ).map((item) => (
                <li key={item.key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className={cn("size-2.5 rounded-xs", item.dot)} aria-hidden />
                  {t(item.key)}
                </li>
              ))}
            </ul>
          </Panel>

          {/* Bottom 2-column grid: Inspector + Resources/Events */}
          <div className="grid gap-4 xl:grid-cols-2">
            {/* Inspector */}
            <Panel title={t("details")}>
              <div className="p-3" data-testid="k8s-details">
                {!selectedItem && !selectedNode && !selectedCp && (
                  <p className="text-sm text-muted-foreground">{t("pickHint")}</p>
                )}

                {selectedCp && (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-mono text-sm font-semibold">{selectedCp.title}</p>
                      <span className="rounded-sm bg-primary/12 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                        Control Plane
                      </span>
                    </div>
                    <p className="text-sm text-muted-foreground">{selectedCp.role[lang]}</p>
                  </div>
                )}

                {selectedNode && (
                  <NodeInspector
                    node={selectedNode}
                    state={clusterState}
                    onSelect={handleSelect}
                    t={t}
                  />
                )}

                {selectedItem && (
                  <ItemInspector item={selectedItem} lang={lang} t={t} />
                )}
              </div>
            </Panel>

            {/* Tabbed Resources / Events */}
            <Panel
              title={
                bottomTab === "resources"
                  ? `${t("k8sResourcesTab")} (${(clusterState?.nodes.length ?? 0) + (clusterState?.items.length ?? 0)})`
                  : `${t("k8sEventsTab")} (${combinedEvents.length})`
              }
              actions={
                <Segmented<"resources" | "events">
                  label={t("k8sBottomTabAria")}
                  value={bottomTab}
                  onChange={setBottomTab}
                  options={[
                    { value: "resources", label: t("k8sResourcesTab") },
                    { value: "events", label: t("k8sEventsTab") },
                  ]}
                />
              }
            >
              {bottomTab === "resources" ? (
                <div className="max-h-[420px] divide-y overflow-auto" data-testid="k8s-resource-list">
                  {(clusterState?.nodes.length ?? 0) === 0 && (clusterState?.items.length ?? 0) === 0 && (
                    <p className="p-3 text-xs text-muted-foreground">{t("k8sNoResources")}</p>
                  )}
                  {(clusterState?.nodes ?? []).map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      aria-pressed={node.id === selectedId}
                      onClick={() => handleSelect(node.id)}
                      className={cn(
                        "grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-accent",
                        node.id === selectedId && "bg-accent",
                      )}
                    >
                      <Server className="size-3.5 shrink-0 text-primary" aria-hidden />
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-xs">{node.name}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Node · {node.cpuUsedM}/{node.cpuCapacityM}m · {node.memUsedMi}/{node.memCapacityMi}Mi
                        </span>
                      </span>
                      <span
                        className={cn(
                          "shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium",
                          node.unschedulable
                            ? "bg-audit/20 text-audit-ink"
                            : node.ready
                              ? "bg-allow/12 text-allow"
                              : "bg-block/12 text-block",
                        )}
                      >
                        {node.unschedulable ? "Cordoned" : node.ready ? "Ready" : "NotReady"}
                      </span>
                    </button>
                  ))}
                  {(clusterState?.items ?? []).map((item) => {
                    const style = STATUS_STYLE[item.status] ?? STATUS_STYLE.Active;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={item.id === selectedId}
                        onClick={() => handleSelect(item.id)}
                        className={cn(
                          "grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-accent",
                          item.id === selectedId && "bg-accent",
                        )}
                      >
                        <span className={cn("size-2.5 rounded-xs", style.dot)} aria-hidden />
                        <span className="min-w-0">
                          <span className="block truncate font-mono text-xs">
                            {item.namespace ? `${item.namespace}/` : ""}
                            {item.name}
                          </span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {item.kind}
                            {item.kind === "Pod"
                              ? ` · ${item.nodeName || t("k8sUnscheduled")}`
                              : item.replicas != null
                                ? ` · ${item.readyReplicas ?? 0}/${item.replicas}`
                                : item.kind === "Service"
                                  ? ` · ${item.endpoints?.length ?? 0} Endpoints`
                                  : ""}
                          </span>
                        </span>
                        <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium", style.badge)}>
                          {item.phase ?? item.status}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <ul className="max-h-[420px] divide-y overflow-auto" data-testid="k8s-event-list">
                  {combinedEvents.length === 0 && (
                    <li className="p-3 text-xs text-muted-foreground">{t("k8sNoEvents")}</li>
                  )}
                  {combinedEvents.map(({ event, fromTrace }) => (
                    <li key={`${fromTrace ? "t" : "c"}-${event.id}`} className="space-y-1 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-medium",
                            event.type === "Warning" ? "bg-block/12 text-block" : "bg-allow/12 text-allow",
                          )}
                        >
                          {event.type}
                        </span>
                        <span
                          className={cn(
                            "rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-medium",
                            COMPONENT_BADGE[event.component],
                          )}
                        >
                          {event.component}
                        </span>
                        {fromTrace && (
                          <span className="rounded-sm bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            {t("k8sTraceEventBadge")}
                          </span>
                        )}
                        <span className="font-mono font-medium text-foreground">{event.reason}</span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">{event.object}</span>
                        <span className="ml-auto font-mono text-[10px] text-muted-foreground">{event.timestamp}</span>
                      </div>
                      <p className="text-muted-foreground">{event.message[lang]}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          {/* Simulation warnings if any */}
          {clusterState && clusterState.warnings.length > 0 && (
            <section className="rounded-lg border bg-card p-3 text-xs">
              <p className="flex items-center gap-1.5 font-display text-sm font-semibold text-audit-ink">
                <AlertTriangle className="size-4" aria-hidden />
                {t("k8sWarnings")}
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {clusterState.warnings.map((w, idx) => (
                  <li key={idx}>{w[lang]}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function HealthStat({
  dot,
  value,
  label,
  tone,
}: {
  dot: string;
  value: string;
  label: string;
  tone?: string | undefined;
}) {
  return (
    <div className="flex items-center gap-1.5 text-xs">
      <span className={cn("size-2.5 shrink-0 rounded-xs", dot)} aria-hidden />
      <span className={cn("font-mono text-sm font-semibold", tone)}>{value}</span>
      <span className="text-muted-foreground">{label}</span>
    </div>
  );
}

function CapacityBar({ label, used, capacity, unit }: { label: string; used: number; capacity: number; unit: string }) {
  const pct = capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0;
  const barTone = pct >= 90 ? "bg-block" : pct >= 70 ? "bg-audit" : "bg-allow";
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-foreground">{label}</span>
        <span className="font-mono text-muted-foreground">
          {used}/{capacity}
          {unit} ({pct}%)
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-sm bg-muted">
        <div className={cn("h-full transition-all", barTone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function NodeInspector({
  node,
  state,
  onSelect,
  t,
}: {
  node: K8sNodeState;
  state: K8sClusterState | null;
  onSelect: (id: string) => void;
  t: (k: DictKey) => string;
}) {
  const labelEntries = Object.entries(node.labels);
  const scheduledPods = (state?.items ?? []).filter((it) => it.kind === "Pod" && it.nodeName === node.name);

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-semibold">{node.name}</p>
          <p className="text-muted-foreground">
            Node · {node.unschedulable ? t("k8sNodeCordoned") : t("k8sNodeSchedulable")}
          </p>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium",
            node.unschedulable
              ? "bg-audit/20 text-audit-ink"
              : node.ready
                ? "bg-allow/12 text-allow"
                : "bg-block/12 text-block",
          )}
        >
          {node.unschedulable ? "Cordoned" : node.ready ? "Ready" : "NotReady"}
        </span>
      </div>

      <div className="space-y-2 rounded-md border bg-muted/40 p-2.5">
        <p className="font-medium text-foreground">{t("k8sNodeCapacity")}</p>
        <CapacityBar label="CPU" used={node.cpuUsedM} capacity={node.cpuCapacityM} unit="m" />
        <CapacityBar label="RAM" used={node.memUsedMi} capacity={node.memCapacityMi} unit="Mi" />
      </div>

      {labelEntries.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("k8sLabels")}</p>
          <div className="flex flex-wrap gap-1">
            {labelEntries.map(([k, v]) => (
              <span key={k} className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {k}={v}
              </span>
            ))}
          </div>
        </div>
      )}

      {node.taints.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("k8sTaints")}</p>
          <div className="flex flex-wrap gap-1">
            {node.taints.map((taint, i) => (
              <span
                key={`${taint.key}-${i}`}
                className="rounded-sm border border-audit/40 bg-audit/15 px-1.5 py-0.5 font-mono text-[11px] text-audit-ink"
              >
                {taint.key}
                {taint.value ? `=${taint.value}` : ""}:{taint.effect}
              </span>
            ))}
          </div>
        </div>
      )}

      {scheduledPods.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">
            {t("k8sPodsOnNode")} ({scheduledPods.length})
          </p>
          <ul className="flex flex-wrap gap-1">
            {scheduledPods.map((pod) => (
              <li key={pod.id}>
                <button
                  type="button"
                  onClick={() => onSelect(pod.id)}
                  className="cursor-pointer rounded-sm border bg-card px-1.5 py-0.5 font-mono text-[11px] hover:bg-accent"
                >
                  {pod.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ItemInspector({ item, lang, t }: { item: K8sWorkloadItem; lang: Lang; t: (k: DictKey) => string }) {
  const style = STATUS_STYLE[item.status] ?? STATUS_STYLE.Active;
  const labelEntries = Object.entries(item.labels);
  const selectorEntries = item.selector ? Object.entries(item.selector) : [];

  return (
    <div className="space-y-2.5 text-xs">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-semibold">
            {item.namespace ? `${item.namespace}/` : ""}
            {item.name}
          </p>
          <p className="truncate font-mono text-muted-foreground">
            {item.kind}
            {item.images.length > 0 ? ` · ${item.images.join(", ")}` : ""}
          </p>
        </div>
        <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium", style.badge)}>
          {item.phase ?? item.status}
        </span>
      </div>

      {(item.reason || item.detail) && (
        <div
          className={cn(
            "rounded-md border p-2",
            item.status === "Error"
              ? "border-block/35 bg-block/8 text-block"
              : item.status === "Pending" || item.status === "Unbound"
                ? "border-audit/35 bg-audit/12 text-audit-ink"
                : "bg-muted/40 text-foreground",
          )}
        >
          {item.reason && <p className="font-mono font-semibold">{item.reason}</p>}
          {item.detail && <p className="mt-0.5">{item.detail[lang]}</p>}
        </div>
      )}

      {item.kind === "Pod" && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          <span>
            Node: <strong className="font-mono text-foreground">{item.nodeName || t("k8sUnscheduled")}</strong>
          </span>
          {(item.cpuRequestM != null || item.memRequestMi != null) && (
            <span>
              {t("k8sRequests")}:{" "}
              <strong className="font-mono text-foreground">
                {item.cpuRequestM ?? 0}m CPU · {item.memRequestMi ?? 0}Mi RAM
              </strong>
            </span>
          )}
          {item.serviceAccountName && (
            <span>
              ServiceAccount: <strong className="font-mono text-foreground">{item.serviceAccountName}</strong>
            </span>
          )}
        </div>
      )}

      {item.replicas != null && (
        <p className="text-muted-foreground">
          Replicas:{" "}
          <strong className="font-mono text-foreground">
            {item.readyReplicas ?? 0}/{item.replicas} Ready
          </strong>
        </p>
      )}

      {item.owners.length > 0 && (
        <p className="text-muted-foreground">
          {t("k8sOwners")}:{" "}
          <span className="font-mono text-foreground">
            {item.owners.map((o) => `${o.kind}/${o.name}`).join(", ")}
          </span>
        </p>
      )}

      {(item.host || item.path || item.backendService) && (
        <div className="rounded-md border bg-muted/40 p-2">
          <p className="font-medium text-foreground">{t("k8sRouting")}</p>
          <p className="mt-0.5 font-mono text-muted-foreground">
            {item.host ?? "*"}
            {item.path ?? "/"} → {item.backendService ?? "–"}
          </p>
        </div>
      )}

      {selectorEntries.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("k8sSelector")}</p>
          <div className="flex flex-wrap gap-1">
            {selectorEntries.map(([k, v]) => (
              <span key={k} className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {k}={v}
              </span>
            ))}
          </div>
        </div>
      )}

      {item.kind === "Service" && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">
            {t("k8sEndpoints")} ({item.endpoints?.length ?? 0})
          </p>
          {item.endpoints && item.endpoints.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {item.endpoints.map((ep) => (
                <span
                  key={ep}
                  className="rounded-sm border border-allow/35 bg-allow/10 px-1.5 py-0.5 font-mono text-[11px] text-allow"
                >
                  {ep}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-block">{t("k8sNoEndpoints")}</p>
          )}
        </div>
      )}

      {item.refs && item.refs.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("k8sMounts")}</p>
          <ul className="space-y-1">
            {item.refs.map((ref, idx) => (
              <li key={`${ref.kind}-${ref.name}-${idx}`} className="flex items-center gap-1.5 font-mono">
                {ref.resolved ? (
                  <Check className="size-3.5 shrink-0 text-allow" aria-hidden />
                ) : (
                  <X className="size-3.5 shrink-0 text-block" aria-hidden />
                )}
                <span className={ref.resolved ? "text-foreground" : "text-block"}>
                  {ref.kind}/{ref.name}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {item.rulesSummary && (
        <div className="rounded-md border bg-muted/40 p-2">
          <p className="font-medium text-foreground">{t("k8sRules")}</p>
          <p className="mt-0.5 text-muted-foreground">{item.rulesSummary[lang]}</p>
        </div>
      )}

      {labelEntries.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("k8sLabels")}</p>
          <div className="flex flex-wrap gap-1">
            {labelEntries.map(([k, v]) => (
              <span key={k} className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {k}={v}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
