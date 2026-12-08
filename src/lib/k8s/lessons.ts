import { stringify } from "yaml";
import { evaluateRbac, simulatePodTraffic } from "./engine";
import lessonsContent from "./lessons-content.json";
import type {
  K8sActionId,
  K8sChallengeResult,
  K8sClusterState,
  K8sHttpQuery,
  K8sLesson,
  K8sPodTrafficQuery,
  K8sRbacQuery,
  K8sWorkloadItem,
  L,
  TrafficTrace,
} from "./types";

const l = (vi: string, en: string): L => ({ vi, en });
const ok = (vi: string, en: string): K8sChallengeResult => ({ passed: true, message: l(vi, en) });
const fail = (vi: string, en: string): K8sChallengeResult => ({ passed: false, message: l(vi, en) });
const toYaml = (doc: Record<string, unknown>): string => stringify(doc, { indent: 2 }).trimEnd();
const joinDocs = (...docs: Record<string, unknown>[]): string => `${docs.map(toYaml).join("\n---\n")}\n`;

function nodeDoc(opts: {
  name: string;
  labels: Record<string, string>;
  cpu: string;
  memory: string;
  taints?: { key: string; value: string; effect: string }[];
}): Record<string, unknown> {
  return {
    apiVersion: "v1",
    kind: "Node",
    metadata: { name: opts.name, labels: opts.labels },
    ...(opts.taints ? { spec: { taints: opts.taints } } : {}),
    status: { allocatable: { cpu: opts.cpu, memory: opts.memory } },
  };
}

function deploymentDoc(opts: {
  name: string;
  replicas: number;
  containerName?: string;
  image: string;
  port?: number;
  cpu?: string;
  memory?: string;
  limits?: { cpu: string; memory: string };
  nodeSelector?: Record<string, string>;
  tolerations?: { key: string; operator: string; value: string; effect: string }[];
  envFrom?: Record<string, unknown>[];
  volumeMounts?: { name: string; mountPath: string }[];
  volumes?: Record<string, unknown>[];
}): Record<string, unknown> {
  const container: Record<string, unknown> = {
    name: opts.containerName ?? opts.name,
    image: opts.image,
    ...(opts.port !== undefined ? { ports: [{ containerPort: opts.port }] } : {}),
    ...(opts.envFrom ? { envFrom: opts.envFrom } : {}),
    ...(opts.volumeMounts ? { volumeMounts: opts.volumeMounts } : {}),
    resources: {
      requests: { cpu: opts.cpu ?? "200m", memory: opts.memory ?? "256Mi" },
      ...(opts.limits ? { limits: opts.limits } : {}),
    },
  };
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: opts.name, namespace: "default", labels: { app: opts.name } },
    spec: {
      replicas: opts.replicas,
      selector: { matchLabels: { app: opts.name } },
      template: {
        metadata: { labels: { app: opts.name } },
        spec: {
          ...(opts.nodeSelector ? { nodeSelector: opts.nodeSelector } : {}),
          ...(opts.tolerations ? { tolerations: opts.tolerations } : {}),
          containers: [container],
          ...(opts.volumes ? { volumes: opts.volumes } : {}),
        },
      },
    },
  };
}

function serviceDoc(name: string, selectorApp: string, port: number): Record<string, unknown> {
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name, namespace: "default" },
    spec: { selector: { app: selectorApp }, ports: [{ port, targetPort: port }] },
  };
}

function networkPolicyDoc(opts: {
  name: string;
  podApp: string;
  allowFromApp?: string;
  port?: number;
}): Record<string, unknown> {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { name: opts.name, namespace: "default" },
    spec: {
      podSelector: { matchLabels: { app: opts.podApp } },
      policyTypes: ["Ingress"],
      ingress: opts.allowFromApp
        ? [
            {
              from: [{ podSelector: { matchLabels: { app: opts.allowFromApp } } }],
              ...(opts.port !== undefined ? { ports: [{ protocol: "TCP", port: opts.port }] } : {}),
            },
          ]
        : [],
    },
  };
}

const STANDARD_TWO_NODES = joinDocs(
  nodeDoc({ name: "worker-1", labels: { role: "worker", zone: "az-a" }, cpu: "2000m", memory: "2048Mi" }),
  nodeDoc({ name: "worker-2", labels: { role: "worker", zone: "az-b" }, cpu: "2000m", memory: "2048Mi" }),
);

const SCHEDULING_NODES = joinDocs(
  nodeDoc({ name: "worker-1", labels: { tier: "general" }, cpu: "2000m", memory: "2048Mi" }),
  nodeDoc({
    name: "worker-2",
    labels: { accelerator: "gpu" },
    cpu: "4000m",
    memory: "8192Mi",
    taints: [{ key: "dedicated", value: "gpu", effect: "NoSchedule" }],
  }),
);

const findItem = (state: K8sClusterState, kind: string, name: string): K8sWorkloadItem | undefined =>
  state.items.find((item) => item.kind === kind && item.name === name && item.namespace === "default");

const podsOwnedByDeployment = (state: K8sClusterState, deploymentName: string): K8sWorkloadItem[] =>
  state.items.filter(
    (item) =>
      item.kind === "Pod" &&
      item.namespace === "default" &&
      item.owners.some((o) => o.kind === "Deployment" && o.name === deploymentName),
  );

const DEBUG_POD_DOC: Record<string, unknown> = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "debug-pod", namespace: "default", labels: { app: "debug" } },
  spec: {
    containers: [
      { name: "busybox", image: "busybox:1.36", resources: { requests: { cpu: "100m", memory: "128Mi" } } },
    ],
  },
};

const SHOP_DEPLOYMENT = deploymentDoc({ name: "shop", replicas: 2, image: "shop:1.0", port: 80 });
const SHOP_INGRESS: Record<string, unknown> = {
  apiVersion: "networking.k8s.io/v1",
  kind: "Ingress",
  metadata: { name: "shop-ingress", namespace: "default" },
  spec: {
    rules: [
      {
        host: "shop.local",
        http: {
          paths: [
            {
              path: "/shop",
              pathType: "Prefix",
              backend: { service: { name: "shop-svc", port: { number: 80 } } },
            },
          ],
        },
      },
    ],
  },
};

const WEB_FRONT_DEPLOYMENT = deploymentDoc({
  name: "web-front",
  replicas: 1,
  image: "nginx:1.25",
  cpu: "250m",
  memory: "256Mi",
  limits: { cpu: "500m", memory: "512Mi" },
  nodeSelector: { tier: "general" },
});
const ML_WORKER_OPTS = {
  name: "ml-worker",
  replicas: 1,
  image: "ml-worker:1.0",
  cpu: "1000m",
  memory: "1024Mi",
  limits: { cpu: "2000m", memory: "2048Mi" },
  nodeSelector: { accelerator: "gpu" },
};

const LESSON_5_DOCS: Record<string, unknown>[] = [
  {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "orders-secret", namespace: "default" },
    type: "Opaque",
    stringData: { DB_PASSWORD: "demo-password" },
  },
  {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "orders-data", namespace: "default" },
    spec: {
      storageClassName: "standard",
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: "5Gi" } },
    },
  },
  deploymentDoc({
    name: "orders",
    replicas: 2,
    image: "orders:1.2",
    envFrom: [{ configMapRef: { name: "orders-config" } }, { secretRef: { name: "orders-secret" } }],
    volumeMounts: [{ name: "data", mountPath: "/var/lib/orders" }],
    volumes: [{ name: "data", persistentVolumeClaim: { claimName: "orders-data" } }],
  }),
];

const LESSON_6_DOCS: Record<string, unknown>[] = [
  deploymentDoc({ name: "frontend", replicas: 1, image: "frontend:1.0" }),
  deploymentDoc({ name: "postgres", replicas: 1, image: "postgres:16", port: 5432, cpu: "300m", memory: "512Mi" }),
  serviceDoc("db-svc", "postgres", 5432),
  networkPolicyDoc({ name: "deny-all", podApp: "postgres" }),
  { apiVersion: "v1", kind: "ServiceAccount", metadata: { name: "viewer", namespace: "default" } },
  {
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "Role",
    metadata: { name: "pod-reader", namespace: "default" },
    rules: [{ apiGroups: [""], resources: ["pods"], verbs: ["get", "list"] }],
  },
];

const LESSON_6_TRAFFIC_CHECK: K8sPodTrafficQuery = {
  fromPodPrefix: "frontend",
  toService: "db-svc",
  namespace: "default",
};

const LESSON_6_RBAC_CHECK: K8sRbacQuery = {
  serviceAccount: "viewer",
  namespace: "default",
  verb: "get",
  resource: "pods",
};

interface LessonRuntime {
  initialManifests: string;
  solutionManifests: string;
  initialNodes: string;
  verify: K8sLesson["challenge"]["verify"];
}

const LESSON_RUNTIME: Record<string, LessonRuntime> = {
  "control-plane": {
    initialManifests: joinDocs(
      deploymentDoc({ name: "web", replicas: 2, containerName: "nginx", image: "nginx:1.25", port: 80 }),
      serviceDoc("web-svc", "web", 80),
    ),
    solutionManifests: joinDocs(
      deploymentDoc({ name: "web", replicas: 3, containerName: "nginx", image: "nginx:1.25", port: 80 }),
      serviceDoc("web-svc", "web", 80),
    ),
    initialNodes: STANDARD_TWO_NODES,
    verify: (state) => {
      const deploy = findItem(state, "Deployment", "web");
      if (!deploy) return fail("Thiếu Deployment web trong namespace default.", "Deployment web is missing in namespace default.");
      const runningPods = podsOwnedByDeployment(state, "web").filter((p) => p.phase === "Running");
      if ((deploy.replicas ?? 0) < 3 || runningPods.length < 3) {
        return fail(
          `Deployment web mới có ${runningPods.length}/3 Pod Running (replicas hiện tại: ${deploy.replicas ?? 0}). Tăng replicas lên 3 và lưu lại.`,
          `Deployment web has ${runningPods.length}/3 Running Pods (current replicas: ${deploy.replicas ?? 0}). Set replicas to 3 and save.`,
        );
      }
      return ok(
        `Đạt: Deployment web có ${runningPods.length} Pod Running phân bổ trên cluster.`,
        `Passed: Deployment web has ${runningPods.length} Running Pods scheduled across the cluster.`,
      );
    },
  },
  workloads: {
    initialManifests: joinDocs(deploymentDoc({ name: "api", replicas: 2, image: "app:v1", port: 8080 }), DEBUG_POD_DOC),
    solutionManifests: joinDocs(deploymentDoc({ name: "api", replicas: 3, image: "app:v2", port: 8080 }), DEBUG_POD_DOC),
    initialNodes: STANDARD_TWO_NODES,
    verify: (state) => {
      if (!findItem(state, "Deployment", "api")) {
        return fail("Thiếu Deployment api trong namespace default.", "Deployment api is missing in namespace default.");
      }
      const runningPods = podsOwnedByDeployment(state, "api").filter((p) => p.phase === "Running");
      const allV2 = runningPods.length > 0 && runningPods.every((pod) => pod.images.length > 0 && pod.images.every((img) => img === "app:v2"));
      if (runningPods.length < 3 && !allV2) {
        return fail(
          `Deployment api mới có ${runningPods.length}/3 Pod Running và chưa chạy image app:v2.`,
          `Deployment api has ${runningPods.length}/3 Running Pods and is not yet on image app:v2.`,
        );
      }
      if (runningPods.length < 3) {
        return fail(
          `Deployment api đã dùng app:v2 nhưng mới có ${runningPods.length}/3 Pod Running. Tăng replicas lên ít nhất 3.`,
          `Deployment api is on app:v2, but only ${runningPods.length}/3 Pods are Running. Scale replicas to at least 3.`,
        );
      }
      if (!allV2) {
        const imgs = Array.from(new Set(runningPods.flatMap((p) => p.images))).join(", ") || "none";
        return fail(
          `Deployment api đã có ${runningPods.length} Pod Running nhưng vẫn chạy ${imgs}. Đổi image sang app:v2.`,
          `Deployment api has ${runningPods.length} Running Pods, but still uses ${imgs}. Update the image to app:v2.`,
        );
      }
      return ok(
        `Đạt: Deployment api có ${runningPods.length} Pod Running, tất cả đều dùng image app:v2.`,
        `Passed: Deployment api has ${runningPods.length} Running Pods, all using image app:v2.`,
      );
    },
  },
  networking: {
    initialManifests: joinDocs(SHOP_DEPLOYMENT, serviceDoc("shop-svc", "shop-v2", 80), SHOP_INGRESS),
    solutionManifests: joinDocs(SHOP_DEPLOYMENT, serviceDoc("shop-svc", "shop", 80), SHOP_INGRESS),
    initialNodes: STANDARD_TWO_NODES,
    verify: (state, lastTrace) => {
      const svc = findItem(state, "Service", "shop-svc");
      if (!svc) return fail("Thiếu Service shop-svc trong namespace default.", "Service shop-svc is missing in namespace default.");
      const endpoints = svc.endpoints?.length ?? 0;
      if (endpoints < 2) {
        return fail(
          `Service shop-svc mới có ${endpoints}/2 Endpoints. Kiểm tra spec.selector của shop-svc có khớp label app: shop trên Pod không.`,
          `Service shop-svc has ${endpoints}/2 Endpoints. Check that shop-svc's spec.selector matches Pod label app: shop.`,
        );
      }
      return lastTrace?.kind === "http" && lastTrace.ok
        ? ok(
            `Đạt: shop-svc có ${endpoints} Endpoints sẵn sàng và HTTP request trả về 200 OK.`,
            `Passed: shop-svc has ${endpoints} ready Endpoints and the HTTP request returned 200 OK.`,
          )
        : ok(
            `Đạt: shop-svc đã khớp ${endpoints} Endpoints. Bấm Gửi HTTP request để kiểm tra phản hồi 200 OK qua Ingress → Service → Pod.`,
            `Passed: shop-svc matched ${endpoints} Endpoints. Click Send HTTP request to confirm 200 OK along Ingress → Service → Pod.`,
          );
    },
  },
  scheduling: {
    initialManifests: joinDocs(WEB_FRONT_DEPLOYMENT, deploymentDoc(ML_WORKER_OPTS)),
    solutionManifests: joinDocs(
      WEB_FRONT_DEPLOYMENT,
      deploymentDoc({
        ...ML_WORKER_OPTS,
        tolerations: [{ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoSchedule" }],
      }),
    ),
    initialNodes: SCHEDULING_NODES,
    verify: (state) => {
      const worker2 = state.nodes.find((n) => n.name === "worker-2");
      const keepsTaint = Boolean(
        worker2?.taints.some((t) => t.key === "dedicated" && t.value === "gpu" && t.effect === "NoSchedule"),
      );
      if (!keepsTaint) {
        return fail(
          "Giữ nguyên taint dedicated=gpu:NoSchedule trên worker-2 và xử lý bằng tolerations trong Deployment ml-worker.",
          "Keep taint dedicated=gpu:NoSchedule on worker-2 and solve it by adding tolerations on Deployment ml-worker.",
        );
      }
      const runningOnGpu = podsOwnedByDeployment(state, "ml-worker").filter(
        (p) => p.phase === "Running" && p.nodeName === "worker-2",
      );
      if (runningOnGpu.length === 0) {
        return fail(
          "Pod ml-worker chưa ở trạng thái Running trên worker-2. Thêm tolerations khớp taint dedicated=gpu:NoSchedule rồi lưu lại.",
          "ml-worker is not Running on worker-2 yet. Add tolerations matching dedicated=gpu:NoSchedule and save.",
        );
      }
      if (state.stats.pendingPods > 0) {
        return fail(
          `Cluster vẫn còn ${state.stats.pendingPods} Pod Pending. Kiểm tra xem có Node nào đang Cordoned không.`,
          `Cluster still has ${state.stats.pendingPods} Pending Pod(s). Check if any Node is Cordoned.`,
        );
      }
      return ok(
        "Đạt: ml-worker đang Running trên worker-2 (GPU) và cluster không còn Pod Pending.",
        "Passed: ml-worker is Running on worker-2 (GPU) with 0 Pending Pods.",
      );
    },
  },
  "config-storage": {
    initialManifests: joinDocs(...LESSON_5_DOCS),
    solutionManifests: joinDocs(...LESSON_5_DOCS, {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "orders-config", namespace: "default" },
      data: { APP_ENV: "production", LOG_LEVEL: "info" },
    }),
    initialNodes: STANDARD_TWO_NODES,
    verify: (state) => {
      if (!findItem(state, "ConfigMap", "orders-config")) {
        return fail(
          "Chưa có ConfigMap orders-config trong namespace default. Pod orders vẫn báo CreateContainerConfigError.",
          "ConfigMap orders-config is missing in namespace default. orders Pods remain in CreateContainerConfigError.",
        );
      }
      const runningOrders = podsOwnedByDeployment(state, "orders").filter((p) => p.phase === "Running");
      if (runningOrders.length < 2 || state.stats.errorPods > 0 || state.stats.pendingPods > 0) {
        return fail(
          `orders mới có ${runningOrders.length}/2 Pod Running (Error: ${state.stats.errorPods}, Pending: ${state.stats.pendingPods}). Kiểm tra lại Secret và PVC.`,
          `orders has ${runningOrders.length}/2 Running Pods (Error: ${state.stats.errorPods}, Pending: ${state.stats.pendingPods}). Check Secret and PVC mounts.`,
        );
      }
      return ok(
        "Đạt: ConfigMap orders-config đã sẵn sàng, 2 Pod orders đang Running và không còn lỗi cấu hình.",
        "Passed: ConfigMap orders-config is present, both orders Pods are Running, and 0 Pods have errors.",
      );
    },
  },
  security: {
    initialManifests: joinDocs(...LESSON_6_DOCS),
    solutionManifests: joinDocs(
      ...LESSON_6_DOCS,
      networkPolicyDoc({ name: "allow-frontend-to-postgres", podApp: "postgres", allowFromApp: "frontend", port: 5432 }),
      {
        apiVersion: "rbac.authorization.k8s.io/v1",
        kind: "RoleBinding",
        metadata: { name: "viewer-pod-reader", namespace: "default" },
        subjects: [{ kind: "ServiceAccount", name: "viewer", namespace: "default" }],
        roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name: "pod-reader" },
      },
    ),
    initialNodes: STANDARD_TWO_NODES,
    verify: (state) => {
      const hasNetPol = state.items.some((item) => item.kind === "NetworkPolicy" && item.namespace === "default");
      if (!hasNetPol) {
        return fail(
          "Không xóa hết NetworkPolicy. Giữ tường lửa cho postgres và thêm rule ingress cho phép app: frontend.",
          "Do not delete all NetworkPolicies. Keep protection on postgres and add an ingress rule allowing app: frontend.",
        );
      }
      const traffic = simulatePodTraffic(state, LESSON_6_TRAFFIC_CHECK);
      const rbac = evaluateRbac(state, LESSON_6_RBAC_CHECK);
      if (!traffic.ok && !rbac.ok) {
        return fail(
          "Cả hai mục đều chưa đạt: frontend vẫn bị chặn khi gọi db-svc và ServiceAccount viewer chưa có quyền get pods.",
          "Both checks still fail: frontend is blocked from db-svc and ServiceAccount viewer cannot get pods.",
        );
      }
      if (!traffic.ok) {
        return fail(
          "RBAC đã đạt, nhưng lưu lượng frontend → db-svc vẫn bị NetworkPolicy chặn. Thêm rule ingress cho label app: frontend.",
          "RBAC passed, but frontend → db-svc traffic is still blocked by NetworkPolicy. Add an ingress rule for app: frontend.",
        );
      }
      if (!rbac.ok) {
        return fail(
          "NetworkPolicy đã đạt, nhưng ServiceAccount viewer vẫn bị từ chối get pods. Thêm RoleBinding gán Role pod-reader cho viewer.",
          "NetworkPolicy passed, but ServiceAccount viewer is still denied get pods. Add a RoleBinding linking viewer to Role pod-reader.",
        );
      }
      return ok(
        "Đạt: frontend đã kết nối được db-svc qua NetworkPolicy và ServiceAccount viewer có quyền get pods.",
        "Passed: frontend reaches db-svc under NetworkPolicy and ServiceAccount viewer is authorized to get pods.",
      );
    },
  },
};

export const K8S_LESSONS: K8sLesson[] = lessonsContent.map((c) => {
  const runtime = LESSON_RUNTIME[c.id];
  if (!runtime) throw new Error(`Missing runtime config for lesson: ${c.id}`);
  return {
    id: c.id,
    order: c.order,
    title: c.title,
    subtitle: c.subtitle,
    overview: c.overview,
    concepts: c.concepts,
    steps: c.steps.map((s) => ({
      title: s.title,
      body: s.body,
      ...(s.action ? { action: s.action as K8sActionId } : {}),
      ...(s.actionLabel ? { actionLabel: s.actionLabel } : {}),
    })),
    challenge: {
      goal: c.goal,
      hint: c.hint,
      verify: runtime.verify,
      solutionManifests: runtime.solutionManifests,
    },
    initialManifests: runtime.initialManifests,
    initialNodes: runtime.initialNodes,
    actions: c.actions as K8sActionId[],
    ...(c.httpCheck ? { httpCheck: c.httpCheck as K8sHttpQuery } : {}),
    ...(c.podTrafficCheck ? { podTrafficCheck: c.podTrafficCheck as K8sPodTrafficQuery } : {}),
    ...(c.rbacCheck ? { rbacCheck: c.rbacCheck as K8sRbacQuery } : {}),
  };
});
