import { describe, expect, it } from "vitest";
import {
  evaluateRbac,
  parseCpuMilli,
  parseMemMi,
  simulateCluster,
  simulateHttpRequest,
  simulateKillPod,
  simulatePodTraffic,
  toggleNodeDrainYaml,
  traceApplyLifecycle,
  updateDeploymentImageYaml,
  updateDeploymentReplicasYaml,
} from "@/lib/k8s/engine";
import { K8S_PLATFORM_H, layoutK8sCluster } from "@/lib/k8s/layout";
import { K8S_LESSONS } from "@/lib/k8s/lessons";
import type { K8sClusterState, K8sSlab } from "@/lib/k8s/types";

const TWO_NODES = `apiVersion: v1
kind: Node
metadata:
  name: worker-1
  labels:
    zone: az-a
    tier: general
status:
  allocatable:
    cpu: "2000m"
    memory: "2048Mi"
---
apiVersion: v1
kind: Node
metadata:
  name: worker-2
  labels:
    zone: az-b
    tier: general
status:
  allocatable:
    cpu: "2000m"
    memory: "2048Mi"
`;

function mustSimulate(manifests: string, nodes = TWO_NODES): K8sClusterState {
  const out = simulateCluster({ manifests, nodes });
  if (!out.ok) {
    throw new Error(out.errors.map((e) => `${e.source}:${e.line ?? "?"} ${e.message.en}`).join("; "));
  }
  return out.state;
}

function slabsOverlap(a: K8sSlab, b: K8sSlab): boolean {
  const eps = 1e-6;
  const ax1 = a.x - a.w / 2;
  const ax2 = a.x + a.w / 2;
  const az1 = a.z - a.d / 2;
  const az2 = a.z + a.d / 2;
  const bx1 = b.x - b.w / 2;
  const bx2 = b.x + b.w / 2;
  const bz1 = b.z - b.d / 2;
  const bz2 = b.z + b.d / 2;
  return ax1 < bx2 - eps && ax2 > bx1 + eps && az1 < bz2 - eps && az2 > bz1 + eps;
}

describe("parseCpuMilli & parseMemMi", () => {
  it("parses valid CPU quantities and returns 0 for invalid inputs", () => {
    expect(parseCpuMilli("250m")).toBe(250);
    expect(parseCpuMilli("1")).toBe(1000);
    expect(parseCpuMilli(1)).toBe(1000);
    expect(parseCpuMilli("0.5")).toBe(500);
    expect(parseCpuMilli(0.25)).toBe(250);
    expect(parseCpuMilli(" 1500m ")).toBe(1500);
    expect(parseCpuMilli("2000u")).toBe(2);
    expect(parseCpuMilli("5000000n")).toBe(5);
    expect(parseCpuMilli("0")).toBe(0);
    expect(parseCpuMilli("")).toBe(0);
    expect(parseCpuMilli("-100m")).toBe(0);
    expect(parseCpuMilli(-1)).toBe(0);
    expect(parseCpuMilli(Number.NaN)).toBe(0);
    expect(parseCpuMilli(Number.POSITIVE_INFINITY)).toBe(0);
    expect(parseCpuMilli("2x")).toBe(0);
    expect(parseCpuMilli(null)).toBe(0);
    expect(parseCpuMilli(undefined)).toBe(0);
    expect(parseCpuMilli({})).toBe(0);
  });

  it("parses valid memory quantities and returns 0 for invalid inputs", () => {
    expect(parseMemMi("256Mi")).toBe(256);
    expect(parseMemMi("1Gi")).toBe(1024);
    expect(parseMemMi("1.5Gi")).toBe(1536);
    expect(parseMemMi("512M")).toBe(512);
    expect(parseMemMi("2G")).toBe(2048);
    expect(parseMemMi("1024Ki")).toBe(1);
    expect(parseMemMi("2048K")).toBe(2);
    expect(parseMemMi("1Ti")).toBe(1024 * 1024);
    expect(parseMemMi(256 * 1024 * 1024)).toBe(256);
    expect(parseMemMi("134217728")).toBe(128);
    expect(parseMemMi("0Mi")).toBe(0);
    expect(parseMemMi("")).toBe(0);
    expect(parseMemMi("-256Mi")).toBe(0);
    expect(parseMemMi(-1024)).toBe(0);
    expect(parseMemMi(Number.NaN)).toBe(0);
    expect(parseMemMi("512MB")).toBe(0);
    expect(parseMemMi(null)).toBe(0);
    expect(parseMemMi(undefined)).toBe(0);
  });
});

describe("simulateCluster YAML parsing & error reporting", () => {
  it("parses multi-document manifests and reports line-numbered syntax errors for manifests and nodes", () => {
    const badManifests = simulateCluster({
      manifests: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: [broken\n",
      nodes: TWO_NODES,
    });
    expect(badManifests.ok).toBe(false);
    if (!badManifests.ok) {
      expect(badManifests.errors.length).toBeGreaterThan(0);
      expect(badManifests.errors[0]?.source).toBe("manifests");
      expect(typeof badManifests.errors[0]?.line).toBe("number");
      expect(badManifests.errors[0]!.line!).toBeGreaterThanOrEqual(1);
    }

    const badNodes = simulateCluster({
      manifests: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: ok\nspec:\n  containers:\n    - name: c\n      image: nginx:1.25\n",
      nodes: "apiVersion: v1\nkind: Node\nmetadata:\n  name: {oops\n",
    });
    expect(badNodes.ok).toBe(false);
    if (!badNodes.ok) {
      expect(badNodes.errors.length).toBeGreaterThan(0);
      expect(badNodes.errors[0]?.source).toBe("nodes");
      expect(typeof badNodes.errors[0]?.line).toBe("number");
      expect(badNodes.errors[0]!.line!).toBeGreaterThanOrEqual(1);
    }

    const nonObjectDoc = simulateCluster({
      manifests: "- just-a-list-not-a-k8s-object\n",
      nodes: TWO_NODES,
    });
    expect(nonObjectDoc.ok).toBe(false);
    if (!nonObjectDoc.ok) {
      expect(nonObjectDoc.errors[0]?.source).toBe("manifests");
    }
  });
});

describe("Deployment expansion, self-healing & YAML mutation helpers", () => {
  const WORKLOADS_YAML = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: default
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
        - name: api
          image: app:v1
          resources:
            requests:
              cpu: "200m"
              memory: "256Mi"
---
apiVersion: v1
kind: Pod
metadata:
  name: debug-pod
  namespace: default
  labels:
    app: debug
spec:
  containers:
    - name: busybox
      image: busybox:1.36
`;

  it("expands Deployment into ReplicaSet and N Pods with owner chains and clamps replicas at 12", () => {
    const state = mustSimulate(WORKLOADS_YAML);
    const deploy = state.items.find((i) => i.id === "Deployment:default:api");
    const rs = state.items.find((i) => i.id === "ReplicaSet:default:api-rs");
    const pods = state.items.filter(
      (i) => i.kind === "Pod" && i.owners.some((o) => o.kind === "Deployment" && o.name === "api"),
    );

    expect(deploy?.status).toBe("Healthy");
    expect(deploy?.replicas).toBe(2);
    expect(deploy?.readyReplicas).toBe(2);
    expect(rs?.generatedFromYaml).toBe(true);
    expect(rs?.sourceKind).toBe("Deployment");
    expect(rs?.sourceName).toBe("api");
    expect(pods).toHaveLength(2);
    for (const p of pods) {
      expect(p.phase).toBe("Running");
      expect(p.generatedFromYaml).toBe(true);
      expect(p.sourceKind).toBe("Deployment");
      expect(p.sourceName).toBe("api");
      expect(p.owners).toEqual([
        { kind: "ReplicaSet", name: "api-rs" },
        { kind: "Deployment", name: "api" },
      ]);
    }

    const huge = mustSimulate(WORKLOADS_YAML.replace("replicas: 2", "replicas: 20"));
    const hugePods = huge.items.filter(
      (i) => i.kind === "Pod" && i.owners.some((o) => o.kind === "Deployment" && o.name === "api"),
    );
    expect(hugePods).toHaveLength(12);
  });

  it("simulates kill-pod self-healing for Deployment Pods and permanent termination for standalone Pods", () => {
    const state = mustSimulate(WORKLOADS_YAML);

    const deployKill = simulateKillPod(state, "Pod:default:api-pod-1");
    expect(deployKill.killedPod?.id).toBe("Pod:default:api-pod-1");
    expect(deployKill.trace.kind).toBe("self-heal");
    expect(deployKill.trace.ok).toBe(true);
    expect(deployKill.trace.hops.map((h) => [h.from, h.to])).toEqual([
      ["Pod:default:api-pod-1", "cp:controller"],
      ["cp:controller", "cp:scheduler"],
      ["cp:scheduler", `node:${deployKill.killedPod?.nodeName}`],
    ]);

    const standaloneKill = simulateKillPod(state, "Pod:default:debug-pod");
    expect(standaloneKill.killedPod?.id).toBe("Pod:default:debug-pod");
    expect(standaloneKill.trace.kind).toBe("self-heal");
    expect(standaloneKill.trace.ok).toBe(false);
    expect(standaloneKill.trace.hops[0]?.status).toBe("error");

    const emptyState = mustSimulate("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: empty\n");
    const noPodKill = simulateKillPod(emptyState);
    expect(noPodKill.killedPod).toBeNull();
    expect(noPodKill.trace.ok).toBe(false);
  });

  it("mutates Deployment replicas, image tags, and Node unschedulable state via YAML helpers", () => {
    const scaledUp = updateDeploymentReplicasYaml(WORKLOADS_YAML, 2, "api");
    expect(mustSimulate(scaledUp).items.find((i) => i.id === "Deployment:default:api")?.replicas).toBe(4);

    // Clamping upper bound (6) and lower bound (0)
    const clampedHigh = updateDeploymentReplicasYaml(WORKLOADS_YAML, 10, "api");
    expect(mustSimulate(clampedHigh).items.find((i) => i.id === "Deployment:default:api")?.replicas).toBe(6);
    const clampedLow = updateDeploymentReplicasYaml(WORKLOADS_YAML, -10, "api");
    expect(mustSimulate(clampedLow).items.find((i) => i.id === "Deployment:default:api")?.replicas).toBe(0);

    // Image tag bumps: :v1 -> :v2 -> :v3, :1.25 -> :1.27, no-tag -> :v2
    const v2Yaml = updateDeploymentImageYaml(WORKLOADS_YAML, "api");
    expect(mustSimulate(v2Yaml).items.find((i) => i.id === "Deployment:default:api")?.images).toEqual(["app:v2"]);
    const v3Yaml = updateDeploymentImageYaml(v2Yaml, "api");
    expect(mustSimulate(v3Yaml).items.find((i) => i.id === "Deployment:default:api")?.images).toEqual(["app:v3"]);

    const minorYaml = updateDeploymentImageYaml(WORKLOADS_YAML.replace("app:v1", "nginx:1.25"), "api");
    expect(mustSimulate(minorYaml).items.find((i) => i.id === "Deployment:default:api")?.images).toEqual(["nginx:1.27"]);

    const untaggedYaml = updateDeploymentImageYaml(WORKLOADS_YAML.replace("app:v1", "ghcr.io/demo/web"), "api");
    expect(mustSimulate(untaggedYaml).items.find((i) => i.id === "Deployment:default:api")?.images).toEqual([
      "ghcr.io/demo/web:v2",
    ]);

    // Toggle node drain on and off
    const drained = toggleNodeDrainYaml(TWO_NODES, "worker-1");
    expect(drained).not.toBeNull();
    expect(drained?.nodeName).toBe("worker-1");
    expect(drained?.unschedulable).toBe(true);
    const drainedState = mustSimulate(WORKLOADS_YAML, drained!.yaml);
    expect(drainedState.nodes.find((n) => n.name === "worker-1")?.unschedulable).toBe(true);
    expect(drainedState.nodes.find((n) => n.name === "worker-1")?.pods).toHaveLength(0);

    // Calling without nodeName uncordons the cordoned node
    const uncordoned = toggleNodeDrainYaml(drained!.yaml);
    expect(uncordoned?.nodeName).toBe("worker-1");
    expect(uncordoned?.unschedulable).toBe(false);
  });
});

describe("Scheduler: bin-packing, exhaustion, nodeSelector, taints/tolerations & drain", () => {
  it("spreads pods across least-allocated nodes and marks pods Pending when CPU or RAM is exhausted", () => {
    const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: heavy
spec:
  replicas: 3
  selector:
    matchLabels:
      app: heavy
  template:
    metadata:
      labels:
        app: heavy
    spec:
      containers:
        - name: app
          image: heavy:v1
          resources:
            requests:
              cpu: "1500m"
              memory: "1024Mi"
`;
    const state = mustSimulate(manifest);
    const pods = state.items.filter((i) => i.kind === "Pod");
    const running = pods.filter((p) => p.phase === "Running");
    const pending = pods.filter((p) => p.phase === "Pending");

    expect(running).toHaveLength(2);
    expect(new Set(running.map((p) => p.nodeName))).toEqual(new Set(["worker-1", "worker-2"]));
    expect(pending).toHaveLength(1);
    expect(pending[0]?.reason).toBe("FailedScheduling");
    expect(pending[0]?.detail?.en).toMatch(/CPU|memory/i);
  });

  it("enforces nodeSelector, Equal/Exists tolerations, and unschedulable (cordoned) nodes", () => {
    const nodes = `apiVersion: v1
kind: Node
metadata:
  name: gpu-1
  labels:
    accelerator: gpu
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoSchedule
status:
  allocatable:
    cpu: "4000m"
    memory: "4096Mi"
---
apiVersion: v1
kind: Node
metadata:
  name: drained-1
  labels:
    tier: general
spec:
  unschedulable: true
status:
  allocatable:
    cpu: "2000m"
    memory: "2048Mi"
`;

    const manifests = `apiVersion: v1
kind: Pod
metadata:
  name: pod-equal-ok
spec:
  nodeSelector:
    accelerator: gpu
  tolerations:
    - key: dedicated
      operator: Equal
      value: gpu
      effect: NoSchedule
  containers:
    - name: c
      image: ml:v1
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-exists-ok
spec:
  nodeSelector:
    accelerator: gpu
  tolerations:
    - key: dedicated
      operator: Exists
      effect: NoSchedule
  containers:
    - name: c
      image: ml:v1
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-no-toleration
spec:
  nodeSelector:
    accelerator: gpu
  containers:
    - name: c
      image: ml:v1
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-bad-selector
spec:
  nodeSelector:
    disk: nvme
  containers:
    - name: c
      image: app:v1
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-only-drained
spec:
  nodeSelector:
    tier: general
  containers:
    - name: c
      image: app:v1
`;

    const state = mustSimulate(manifests, nodes);
    const byName = (name: string) => state.items.find((i) => i.kind === "Pod" && i.name === name);

    expect(byName("pod-equal-ok")?.phase).toBe("Running");
    expect(byName("pod-equal-ok")?.nodeName).toBe("gpu-1");
    expect(byName("pod-exists-ok")?.phase).toBe("Running");
    expect(byName("pod-exists-ok")?.nodeName).toBe("gpu-1");

    expect(byName("pod-no-toleration")?.phase).toBe("Pending");
    expect(byName("pod-no-toleration")?.reason).toBe("FailedScheduling");
    expect(byName("pod-no-toleration")?.detail?.en).toMatch(/taint/i);

    expect(byName("pod-bad-selector")?.phase).toBe("Pending");
    expect(byName("pod-bad-selector")?.reason).toBe("FailedScheduling");
    expect(byName("pod-bad-selector")?.detail?.en).toMatch(/nodeSelector/i);

    expect(byName("pod-only-drained")?.phase).toBe("Pending");
    expect(byName("pod-only-drained")?.reason).toBe("FailedScheduling");
    expect(byName("pod-only-drained")?.detail?.en).toMatch(/cordoned|unschedulable/i);
  });
});

describe("ConfigMap, Secret & PVC validation", () => {
  it("flags CreateContainerConfigError when required ConfigMap or Secret is missing, and resolves mounts when present", () => {
    const missingCfg = `apiVersion: v1
kind: Pod
metadata:
  name: missing-cm
spec:
  containers:
    - name: app
      image: app:v1
      envFrom:
        - configMapRef:
            name: nope-cm
---
apiVersion: v1
kind: Pod
metadata:
  name: missing-secret
spec:
  containers:
    - name: app
      image: app:v1
      env:
        - name: DB_PASS
          valueFrom:
            secretKeyRef:
              name: nope-secret
              key: pass
---
apiVersion: v1
kind: Pod
metadata:
  name: optional-cm
spec:
  containers:
    - name: app
      image: app:v1
      envFrom:
        - configMapRef:
            name: optional-missing
            optional: true
`;
    const errState = mustSimulate(missingCfg);
    const pCm = errState.items.find((i) => i.name === "missing-cm");
    const pSec = errState.items.find((i) => i.name === "missing-secret");
    const pOpt = errState.items.find((i) => i.name === "optional-cm");

    expect(pCm?.phase).toBe("ConfigError");
    expect(pCm?.reason).toBe("CreateContainerConfigError");
    expect(pSec?.phase).toBe("ConfigError");
    expect(pSec?.reason).toBe("CreateContainerConfigError");
    expect(pOpt?.phase).toBe("Running");

    const resolvedState = mustSimulate(`apiVersion: v1
kind: ConfigMap
metadata:
  name: app-cm
data:
  MODE: prod
---
apiVersion: v1
kind: Secret
metadata:
  name: app-sec
stringData:
  KEY: val
---
apiVersion: v1
kind: Pod
metadata:
  name: ok-pod
spec:
  containers:
    - name: app
      image: app:v1
      envFrom:
        - configMapRef:
            name: app-cm
        - secretRef:
            name: app-sec
`);
    const okPod = resolvedState.items.find((i) => i.name === "ok-pod");
    expect(okPod?.phase).toBe("Running");
    expect(okPod?.refs?.every((r) => r.resolved)).toBe(true);
    expect(
      resolvedState.relations.filter((r) => r.type === "mount" && r.fromId === "Pod:default:ok-pod"),
    ).toHaveLength(2);
  });

  it("distinguishes Bound vs Unbound PVC and marks Pods with UnboundPersistentVolumeClaim", () => {
    const manifests = `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: bound-pvc
spec:
  storageClassName: standard
  resources:
    requests:
      storage: 5Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: broken-pvc
spec:
  storageClassName: missing
  resources:
    requests:
      storage: 5Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-bound
spec:
  containers:
    - name: app
      image: app:v1
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: bound-pvc
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-unbound
spec:
  containers:
    - name: app
      image: app:v1
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: broken-pvc
`;
    const state = mustSimulate(manifests);
    expect(state.items.find((i) => i.id === "PersistentVolumeClaim:default:bound-pvc")?.status).toBe("Bound");
    expect(state.items.find((i) => i.id === "PersistentVolumeClaim:default:broken-pvc")?.status).toBe("Unbound");
    expect(state.items.find((i) => i.name === "pod-bound")?.phase).toBe("Running");
    const unboundPod = state.items.find((i) => i.name === "pod-unbound");
    expect(unboundPod?.phase).toBe("Pending");
    expect(unboundPod?.reason).toBe("UnboundPersistentVolumeClaim");
  });
});

describe("Networking: Ingress, Service, Endpoints & NetworkPolicy", () => {
  const BASE_NET = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginx:1.25
          ports:
            - containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: web-svc
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 80
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web-ing
spec:
  rules:
    - host: web.local
      http:
        paths:
          - path: /app
            pathType: Prefix
            backend:
              service:
                name: web-svc
                port:
                  number: 80
`;

  it("traces Ingress -> Service -> Running Pod (200 OK) and returns 503 No Endpoints on selector mismatch", () => {
    const okState = mustSimulate(BASE_NET);
    const svc = okState.items.find((i) => i.id === "Service:default:web-svc");
    expect(svc?.endpoints).toHaveLength(2);

    const okTrace = simulateHttpRequest(okState, { host: "web.local", path: "/app" });
    expect(okTrace.ok).toBe(true);
    expect(okTrace.hops.map((h) => h.status)).toEqual(["ok", "ok", "ok"]);
    expect(okTrace.hops[0]?.from).toBe("external:client");
    expect(okTrace.hops[0]?.to).toBe("Ingress:default:web-ing");
    expect(okTrace.hops[1]?.to).toBe("Service:default:web-svc");

    const brokenState = mustSimulate(BASE_NET.replace("selector:\n    app: web", "selector:\n    app: wrong"));
    const brokenSvc = brokenState.items.find((i) => i.id === "Service:default:web-svc");
    expect(brokenSvc?.endpoints).toHaveLength(0);

    const failTrace = simulateHttpRequest(brokenState, { host: "web.local", path: "/app" });
    expect(failTrace.ok).toBe(false);
    expect(failTrace.summary.en).toMatch(/503|0 Endpoints/i);
    expect(failTrace.hops.some((h) => h.status === "error")).toBe(true);
  });

  it("blocks traffic under default-deny NetworkPolicy and allows traffic when matching selector rule is added", () => {
    const podsAndSvc = `apiVersion: v1
kind: Pod
metadata:
  name: frontend-1
  labels:
    app: frontend
spec:
  containers:
    - name: fe
      image: fe:v1
---
apiVersion: v1
kind: Pod
metadata:
  name: db-1
  labels:
    app: db
spec:
  containers:
    - name: db
      image: postgres:16
---
apiVersion: v1
kind: Service
metadata:
  name: db-svc
spec:
  selector:
    app: db
  ports:
    - port: 5432
      targetPort: 5432
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-all-db
spec:
  podSelector:
    matchLabels:
      app: db
  policyTypes:
    - Ingress
`;
    const denyState = mustSimulate(podsAndSvc);
    const blocked = simulatePodTraffic(denyState, {
      fromPodPrefix: "frontend",
      toService: "db-svc",
      namespace: "default",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.hops.some((h) => h.status === "blocked")).toBe(true);

    const allowPolicy = `
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-fe-to-db
spec:
  podSelector:
    matchLabels:
      app: db
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app: frontend
      ports:
        - port: 5432
`;
    const allowState = mustSimulate(podsAndSvc + allowPolicy);
    const allowed = simulatePodTraffic(allowState, {
      fromPodPrefix: "frontend",
      toService: "db-svc",
      namespace: "default",
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.hops.every((h) => h.status === "ok")).toBe(true);
  });
});

describe("RBAC evaluation", () => {
  const RBAC_YAML = `apiVersion: v1
kind: ServiceAccount
metadata:
  name: viewer
  namespace: default
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: ops-admin
  namespace: default
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: unprivileged
  namespace: default
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader
  namespace: default
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: viewer-binding
  namespace: default
subjects:
  - kind: ServiceAccount
    name: viewer
    namespace: default
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: super-admin
rules:
  - apiGroups: ["*"]
    resources: ["*"]
    verbs: ["*"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: ops-admin-binding
subjects:
  - kind: ServiceAccount
    name: ops-admin
    namespace: default
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: super-admin
`;

  it("evaluates RoleBinding, ClusterRoleBinding wildcards, and denied requests", () => {
    const state = mustSimulate(RBAC_YAML);

    const allowGetPods = evaluateRbac(state, {
      serviceAccount: "viewer",
      namespace: "default",
      verb: "get",
      resource: "pods",
    });
    expect(allowGetPods.ok).toBe(true);
    expect(allowGetPods.hops.map((h) => h.to)).toEqual([
      "RoleBinding:default:viewer-binding",
      "Role:default:pod-reader",
      "cp:apiserver",
    ]);

    const denyDeletePods = evaluateRbac(state, {
      serviceAccount: "viewer",
      namespace: "default",
      verb: "delete",
      resource: "pods",
    });
    expect(denyDeletePods.ok).toBe(false);
    expect(denyDeletePods.hops.some((h) => h.status === "blocked")).toBe(true);

    const allowWildcard = evaluateRbac(state, {
      serviceAccount: "ops-admin",
      namespace: "default",
      verb: "delete",
      resource: "secrets",
    });
    expect(allowWildcard.ok).toBe(true);
    expect(allowWildcard.hops.some((h) => h.to === "ClusterRoleBinding::ops-admin-binding")).toBe(true);

    const denyNoBinding = evaluateRbac(state, {
      serviceAccount: "unprivileged",
      namespace: "default",
      verb: "get",
      resource: "pods",
    });
    expect(denyNoBinding.ok).toBe(false);
    expect(denyNoBinding.hops[0]?.status).toBe("blocked");
  });
});

describe("All 6 K8S_LESSONS curriculum verification & 3D layout integrity", () => {
  it("has 6 ordered lessons where initial fails challenge and solution passes challenge", () => {
    expect(K8S_LESSONS).toHaveLength(6);

    for (const lesson of K8S_LESSONS) {
      const initialOut = simulateCluster({
        manifests: lesson.initialManifests,
        nodes: lesson.initialNodes,
      });
      expect(initialOut.ok, `Lesson ${lesson.id} initial YAML failed to parse`).toBe(true);
      if (!initialOut.ok) continue;

      const initialTrace = lesson.httpCheck
        ? simulateHttpRequest(initialOut.state, lesson.httpCheck)
        : lesson.podTrafficCheck
          ? simulatePodTraffic(initialOut.state, lesson.podTrafficCheck)
          : traceApplyLifecycle(initialOut.state);

      const initialResult = lesson.challenge.verify(initialOut.state, initialTrace);
      expect(initialResult.passed, `Lesson ${lesson.id} initial state should NOT pass challenge`).toBe(false);

      const solutionOut = simulateCluster({
        manifests: lesson.challenge.solutionManifests,
        nodes: lesson.challenge.solutionNodes ?? lesson.initialNodes,
      });
      expect(solutionOut.ok, `Lesson ${lesson.id} solution YAML failed to parse`).toBe(true);
      if (!solutionOut.ok) continue;

      const solutionTrace = lesson.httpCheck
        ? simulateHttpRequest(solutionOut.state, lesson.httpCheck)
        : lesson.podTrafficCheck
          ? simulatePodTraffic(solutionOut.state, lesson.podTrafficCheck)
          : traceApplyLifecycle(solutionOut.state);

      const solutionResult = lesson.challenge.verify(solutionOut.state, solutionTrace);
      expect(solutionResult.passed, `Lesson ${lesson.id} solution should PASS challenge: ${solutionResult.message.en}`).toBe(
        true,
      );
    }
  });

  it("computes finite, non-overlapping 3D slabs and 100% anchor resolution across all lessons and traces", () => {
    expect(K8S_PLATFORM_H).toBeGreaterThan(0);

    for (const lesson of K8S_LESSONS) {
      for (const variant of ["initial", "solution"] as const) {
        const state = mustSimulate(
          variant === "initial" ? lesson.initialManifests : lesson.challenge.solutionManifests,
          variant === "initial" ? lesson.initialNodes : (lesson.challenge.solutionNodes ?? lesson.initialNodes),
        );
        const layout = layoutK8sCluster(state);

        // Finite bounds & slab dimensions
        for (const n of [layout.minX, layout.maxX, layout.minZ, layout.maxZ]) {
          expect(Number.isFinite(n)).toBe(true);
        }
        expect(layout.maxX).toBeGreaterThan(layout.minX);
        expect(layout.maxZ).toBeGreaterThan(layout.minZ);

        // No overlapping slabs
        for (let i = 0; i < layout.slabs.length; i++) {
          const a = layout.slabs[i]!;
          for (const v of [a.x, a.z, a.w, a.d]) {
            expect(Number.isFinite(v)).toBe(true);
          }
          expect(a.w).toBeGreaterThan(0);
          expect(a.d).toBeGreaterThan(0);
          for (let j = i + 1; j < layout.slabs.length; j++) {
            const b = layout.slabs[j]!;
            expect(
              slabsOverlap(a, b),
              `Slabs ${a.id} and ${b.id} overlap in lesson ${lesson.id} (${variant})`,
            ).toBe(false);
          }
        }

        // Control plane blocks + external client + nodes + all workload items anchored
        for (const cpId of ["external:client", "cp:apiserver", "cp:etcd", "cp:controller", "cp:scheduler"]) {
          const anchor = layout.anchors[cpId];
          expect(anchor, `Missing anchor ${cpId} in ${lesson.id} (${variant})`).toBeDefined();
          expect(anchor!.every((c) => Number.isFinite(c))).toBe(true);
        }
        for (const node of state.nodes) {
          const anchor = layout.anchors[`node:${node.name}`];
          expect(anchor, `Missing node anchor node:${node.name}`).toBeDefined();
          expect(anchor!.every((c) => Number.isFinite(c))).toBe(true);
        }
        for (const item of state.items) {
          const anchor = layout.anchors[item.id];
          expect(anchor, `Missing item anchor ${item.id}`).toBeDefined();
          expect(anchor!.every((c) => Number.isFinite(c))).toBe(true);
        }

        // All trace hop endpoints resolve to valid anchors
        const traces = [
          traceApplyLifecycle(state),
          simulateKillPod(state).trace,
          ...(lesson.httpCheck ? [simulateHttpRequest(state, lesson.httpCheck)] : []),
          ...(lesson.podTrafficCheck ? [simulatePodTraffic(state, lesson.podTrafficCheck)] : []),
          ...(lesson.rbacCheck ? [evaluateRbac(state, lesson.rbacCheck)] : []),
        ];
        for (const tr of traces) {
          for (const hop of tr.hops) {
            expect(layout.anchors[hop.from], `Missing hop.from anchor ${hop.from} in ${lesson.id}`).toBeDefined();
            expect(layout.anchors[hop.to], `Missing hop.to anchor ${hop.to} in ${lesson.id}`).toBeDefined();
          }
        }
      }
    }
  });
});
