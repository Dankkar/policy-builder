import { stringify } from "yaml";
import { evaluateRbac, simulatePodTraffic } from "./engine";
import type {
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

function podsOwnedByDeployment(
  state: K8sClusterState,
  deploymentName: string,
  namespace = "default",
): K8sWorkloadItem[] {
  return state.items.filter(
    (item) =>
      item.kind === "Pod" &&
      item.namespace === namespace &&
      item.owners.some((o) => o.kind === "Deployment" && o.name === deploymentName),
  );
}

/* -------------------------------------------------------------------------- */
/* Lesson 1: Control Plane & apply lifecycle                                  */
/* -------------------------------------------------------------------------- */

const LESSON_1_INITIAL = joinDocs(
  deploymentDoc({ name: "web", replicas: 2, containerName: "nginx", image: "nginx:1.25", port: 80 }),
  serviceDoc("web-svc", "web", 80),
);
const LESSON_1_SOLUTION = joinDocs(
  deploymentDoc({ name: "web", replicas: 3, containerName: "nginx", image: "nginx:1.25", port: 80 }),
  serviceDoc("web-svc", "web", 80),
);

/* -------------------------------------------------------------------------- */
/* Lesson 2: Deployment, ReplicaSet & self-healing                            */
/* -------------------------------------------------------------------------- */

const DEBUG_POD_DOC: Record<string, unknown> = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "debug-pod", namespace: "default", labels: { app: "debug" } },
  spec: {
    containers: [
      {
        name: "busybox",
        image: "busybox:1.36",
        resources: { requests: { cpu: "100m", memory: "128Mi" } },
      },
    ],
  },
};

const LESSON_2_INITIAL = joinDocs(
  deploymentDoc({ name: "api", replicas: 2, image: "app:v1", port: 8080 }),
  DEBUG_POD_DOC,
);
const LESSON_2_SOLUTION = joinDocs(
  deploymentDoc({ name: "api", replicas: 3, image: "app:v2", port: 8080 }),
  DEBUG_POD_DOC,
);

/* -------------------------------------------------------------------------- */
/* Lesson 3: Ingress, Service & Endpoints                                     */
/* -------------------------------------------------------------------------- */

const LESSON_3_HTTP_CHECK: K8sHttpQuery = {
  host: "shop.local",
  path: "/shop",
  serviceFallback: "shop-svc",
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

const LESSON_3_INITIAL = joinDocs(SHOP_DEPLOYMENT, serviceDoc("shop-svc", "shop-v2", 80), SHOP_INGRESS);
const LESSON_3_SOLUTION = joinDocs(SHOP_DEPLOYMENT, serviceDoc("shop-svc", "shop", 80), SHOP_INGRESS);

/* -------------------------------------------------------------------------- */
/* Lesson 4: Scheduling, CPU/RAM & Taints                                     */
/* -------------------------------------------------------------------------- */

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

const LESSON_4_INITIAL = joinDocs(WEB_FRONT_DEPLOYMENT, deploymentDoc(ML_WORKER_OPTS));
const LESSON_4_SOLUTION = joinDocs(
  WEB_FRONT_DEPLOYMENT,
  deploymentDoc({
    ...ML_WORKER_OPTS,
    tolerations: [{ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoSchedule" }],
  }),
);

/* -------------------------------------------------------------------------- */
/* Lesson 5: ConfigMap, Secret & PVC                                          */
/* -------------------------------------------------------------------------- */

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

const LESSON_5_INITIAL = joinDocs(...LESSON_5_DOCS);
const LESSON_5_SOLUTION = joinDocs(...LESSON_5_DOCS, {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "orders-config", namespace: "default" },
  data: { APP_ENV: "production", LOG_LEVEL: "info" },
});

/* -------------------------------------------------------------------------- */
/* Lesson 6: NetworkPolicy & RBAC (bridge to Kyverno)                         */
/* -------------------------------------------------------------------------- */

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

const LESSON_6_INITIAL = joinDocs(...LESSON_6_DOCS);
const LESSON_6_SOLUTION = joinDocs(
  ...LESSON_6_DOCS,
  networkPolicyDoc({ name: "allow-frontend-to-postgres", podApp: "postgres", allowFromApp: "frontend", port: 5432 }),
  {
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "RoleBinding",
    metadata: { name: "viewer-pod-reader", namespace: "default" },
    subjects: [{ kind: "ServiceAccount", name: "viewer", namespace: "default" }],
    roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name: "pod-reader" },
  },
);

/* -------------------------------------------------------------------------- */
/* Curriculum export                                                          */
/* -------------------------------------------------------------------------- */

export const K8S_LESSONS: K8sLesson[] = [
  {
    id: "control-plane",
    order: 1,
    title: l("Control Plane & vòng đời lệnh apply", "Control Plane & apply lifecycle"),
    subtitle: l(
      "API Server → etcd → Controller Manager → Scheduler → Kubelet",
      "API Server → etcd → Controller Manager → Scheduler → Kubelet",
    ),
    overview: l(
      "Khi gửi manifest lên cluster, API Server kiểm tra và lưu vào etcd. Controller Manager tạo đủ Pod theo replicas, Scheduler chọn Node còn tài nguyên, rồi Kubelet khởi chạy container trên Node đó.",
      "When you apply a manifest, the API Server validates and stores it in etcd. The Controller Manager creates Pods to match replicas, the Scheduler picks Nodes with free capacity, and Kubelet starts the containers.",
    ),
    concepts: [
      {
        term: "API Server",
        explain: l(
          "Cổng vào duy nhất của Control Plane: nhận manifest, kiểm tra hợp lệ và ghi trạng thái vào etcd.",
          "The single entry point to the Control Plane: validates manifests and persists state in etcd.",
        ),
      },
      {
        term: "etcd",
        explain: l(
          "Kho lưu trữ trạng thái mong muốn và trạng thái hiện tại của toàn cluster.",
          "Key-value store holding desired and observed state for the entire cluster.",
        ),
      },
      {
        term: "Controller Manager",
        explain: l(
          "Liên tục đối chiếu trạng thái thực tế với manifest, rồi tạo hoặc xóa tài nguyên cho khớp.",
          "Continuously reconciles actual state against manifests by creating or removing resources.",
        ),
      },
      {
        term: "Scheduler & Kubelet",
        explain: l(
          "Scheduler gán Pod vào Node phù hợp; Kubelet chạy trên mỗi Node để tải image và giữ container hoạt động.",
          "The Scheduler binds Pods to fitting Nodes; Kubelet runs on each Node to pull images and keep containers running.",
        ),
      },
    ],
    steps: [
      {
        title: l("Theo dõi vòng đời apply", "Trace the apply lifecycle"),
        body: l(
          "Bấm Chạy luồng apply để xem yêu cầu đi từ API Server qua etcd, Controller Manager, Scheduler đến Pod trên Node.",
          "Click Trace apply flow to watch the request move from API Server through etcd, Controller Manager, and Scheduler onto a Node.",
        ),
        action: "apply-trace",
        actionLabel: l("Chạy luồng apply", "Trace apply flow"),
      },
      {
        title: l("Xem phân bổ Pod trên 2 Node", "Inspect Pod placement across 2 Nodes"),
        body: l(
          "Bấm vào từng Pod web trên worker-1 và worker-2 để xem label, requests và liên kết với Service web-svc.",
          "Click each web Pod on worker-1 and worker-2 to inspect its labels, requests, and link to Service web-svc.",
        ),
      },
      {
        title: l("Tăng replicas lên 3", "Scale replicas to 3"),
        body: l(
          "Sửa replicas: 2 thành replicas: 3 trong Deployment web rồi bấm Lưu & chạy, hoặc bấm Tăng replica (+1).",
          "Change replicas: 2 to replicas: 3 in Deployment web and save, or click Scale up.",
        ),
        action: "scale-up",
        actionLabel: l("Tăng replica (+1)", "Scale up (+1)"),
      },
      {
        title: l("Xác nhận trạng thái trên cluster", "Confirm cluster state"),
        body: l(
          "Xem Scheduler đặt Pod thứ ba lên Node ít tải hơn và web-svc tự cập nhật đủ 3 Endpoints.",
          "Verify the Scheduler places the third Pod on the less loaded Node and web-svc updates to 3 Endpoints.",
        ),
      },
    ],
    challenge: {
      goal: l(
        "Tăng Deployment web lên replicas: 3 và áp dụng để có 3 Pod Running trên cluster.",
        "Scale Deployment web to replicas: 3 and apply so 3 Running Pods exist across the cluster.",
      ),
      hint: l(
        "Đổi spec.replicas của Deployment web từ 2 thành 3 rồi bấm Lưu & chạy (Ctrl/⌘ + S), hoặc bấm Tăng replica (+1).",
        "Change spec.replicas on Deployment web from 2 to 3 and click Save & run (Ctrl/⌘ + S), or use the Scale up button.",
      ),
      verify: (state: K8sClusterState, _lastTrace: TrafficTrace | null) => {
        const deploy = state.items.find(
          (item) => item.kind === "Deployment" && item.name === "web" && item.namespace === "default",
        );
        if (!deploy) {
          return {
            passed: false,
            message: l(
              "Thiếu Deployment web trong namespace default.",
              "Deployment web is missing in namespace default.",
            ),
          };
        }
        const runningPods = podsOwnedByDeployment(state, "web").filter((p) => p.phase === "Running");
        if ((deploy.replicas ?? 0) < 3 || runningPods.length < 3) {
          return {
            passed: false,
            message: l(
              `Deployment web mới có ${runningPods.length}/3 Pod Running (replicas hiện tại: ${deploy.replicas ?? 0}). Tăng replicas lên 3 và lưu lại.`,
              `Deployment web has ${runningPods.length}/3 Running Pods (current replicas: ${deploy.replicas ?? 0}). Set replicas to 3 and save.`,
            ),
          };
        }
        return {
          passed: true,
          message: l(
            `Đạt: Deployment web có ${runningPods.length} Pod Running phân bổ trên cluster.`,
            `Passed: Deployment web has ${runningPods.length} Running Pods scheduled across the cluster.`,
          ),
        };
      },
      solutionManifests: LESSON_1_SOLUTION,
    },
    initialManifests: LESSON_1_INITIAL,
    initialNodes: STANDARD_TWO_NODES,
    actions: ["apply-trace", "scale-up", "scale-down"],
  },

  {
    id: "workloads",
    order: 2,
    title: l("Deployment, ReplicaSet & tự hồi phục", "Deployment, ReplicaSet & self-healing"),
    subtitle: l(
      "Khác biệt giữa Deployment và Pod độc lập khi gặp sự cố",
      "Self-healing Deployments vs standalone Pods",
    ),
    overview: l(
      "Deployment quản lý ReplicaSet để giữ đủ số Pod mong muốn và cập nhật image theo từng bước. Ngược lại, Pod tạo trực tiếp không có controller giám sát nên khi dừng sẽ không tự tạo lại.",
      "A Deployment manages a ReplicaSet to keep the desired Pod count running and roll out new images. A standalone Pod has no controller watching it, so once killed it never comes back.",
    ),
    concepts: [
      {
        term: "Pod",
        explain: l(
          "Đơn vị chạy nhỏ nhất chứa một hoặc nhiều container. Pod chạy độc lập không tự hồi phục khi bị xóa.",
          "The smallest runnable unit holding one or more containers. A standalone Pod is not recreated if terminated.",
        ),
      },
      {
        term: "ReplicaSet",
        explain: l(
          "Giữ đúng số bản sao Pod khớp selector; khi một Pod ngừng chạy, ReplicaSet tạo Pod thay thế ngay.",
          "Maintains the target number of Pods matching a selector and creates a replacement whenever one disappears.",
        ),
      },
      {
        term: "Deployment",
        explain: l(
          "Quản lý vòng đời ReplicaSet, hỗ trợ tăng giảm replicas và rolling update sang image mới.",
          "Manages ReplicaSets declaratively, supporting scaling and rolling updates to a new image.",
        ),
      },
    ],
    steps: [
      {
        title: l("Xóa thử một Pod của Deployment api", "Kill a Pod owned by Deployment api"),
        body: l(
          "Bấm Xóa Pod để mô phỏng sự cố: Controller Manager phát hiện thiếu bản sao và tạo Pod thay thế.",
          "Click Kill Pod to simulate a crash: the Controller Manager detects the missing replica and schedules a replacement.",
        ),
        action: "kill-pod",
        actionLabel: l("Xóa Pod", "Kill Pod"),
      },
      {
        title: l("Đối chiếu với Pod độc lập debug-pod", "Compare with standalone debug-pod"),
        body: l(
          "Chọn debug-pod trong cảnh 3D rồi bấm Xóa Pod. Vì không có ReplicaSet giám sát nên debug-pod dừng hẳn.",
          "Select debug-pod in the 3D scene and click Kill Pod. Without a ReplicaSet watching it, debug-pod terminates permanently.",
        ),
      },
      {
        title: l("Tăng api lên 3 bản sao", "Scale api to 3 replicas"),
        body: l(
          "Sửa replicas thành 3 trong YAML rồi bấm Lưu & chạy, hoặc bấm Tăng replica (+1).",
          "Set replicas to 3 in YAML and save, or click Scale up.",
        ),
        action: "scale-up",
        actionLabel: l("Tăng replica (+1)", "Scale up (+1)"),
      },
      {
        title: l("Cập nhật image lên app:v2", "Roll out image app:v2"),
        body: l(
          "Đổi image: app:v1 thành image: app:v2 trong Deployment api rồi bấm Lưu & chạy, hoặc bấm Rolling update.",
          "Change image: app:v1 to image: app:v2 in Deployment api and save, or click Rolling update.",
        ),
        action: "rolling-update",
        actionLabel: l("Rolling update", "Rolling update"),
      },
    ],
    challenge: {
      goal: l(
        "Deployment api có ít nhất 3 Pod Running và tất cả đều chạy image app:v2.",
        "Deployment api has at least 3 Running Pods and all of them use image app:v2.",
      ),
      hint: l(
        "Sửa replicas: 3 và image: app:v2 trong Deployment api rồi bấm Lưu & chạy, hoặc bấm Tăng replica (+1) và Rolling update.",
        "Set replicas: 3 and image: app:v2 on Deployment api and save, or use Scale up and Rolling update.",
      ),
      verify: (state: K8sClusterState, _lastTrace: TrafficTrace | null) => {
        const deploy = state.items.find(
          (item) => item.kind === "Deployment" && item.name === "api" && item.namespace === "default",
        );
        if (!deploy) {
          return {
            passed: false,
            message: l(
              "Thiếu Deployment api trong namespace default.",
              "Deployment api is missing in namespace default.",
            ),
          };
        }
        const runningPods = podsOwnedByDeployment(state, "api").filter((p) => p.phase === "Running");
        const allV2 =
          runningPods.length > 0 &&
          runningPods.every((pod) => pod.images.length > 0 && pod.images.every((img) => img === "app:v2"));

        if (runningPods.length < 3 && !allV2) {
          return {
            passed: false,
            message: l(
              `Deployment api mới có ${runningPods.length}/3 Pod Running và chưa chạy image app:v2.`,
              `Deployment api has ${runningPods.length}/3 Running Pods and is not yet on image app:v2.`,
            ),
          };
        }
        if (runningPods.length < 3) {
          return {
            passed: false,
            message: l(
              `Deployment api đã dùng app:v2 nhưng mới có ${runningPods.length}/3 Pod Running. Tăng replicas lên ít nhất 3.`,
              `Deployment api is on app:v2, but only ${runningPods.length}/3 Pods are Running. Scale replicas to at least 3.`,
            ),
          };
        }
        if (!allV2) {
          const imgs = Array.from(new Set(runningPods.flatMap((p) => p.images))).join(", ") || "none";
          return {
            passed: false,
            message: l(
              `Deployment api đã có ${runningPods.length} Pod Running nhưng vẫn chạy ${imgs}. Đổi image sang app:v2.`,
              `Deployment api has ${runningPods.length} Running Pods, but still uses ${imgs}. Update the image to app:v2.`,
            ),
          };
        }
        return {
          passed: true,
          message: l(
            `Đạt: Deployment api có ${runningPods.length} Pod Running, tất cả đều dùng image app:v2.`,
            `Passed: Deployment api has ${runningPods.length} Running Pods, all using image app:v2.`,
          ),
        };
      },
      solutionManifests: LESSON_2_SOLUTION,
    },
    initialManifests: LESSON_2_INITIAL,
    initialNodes: STANDARD_TWO_NODES,
    actions: ["kill-pod", "scale-up", "scale-down", "rolling-update"],
  },

  {
    id: "networking",
    order: 3,
    title: l("Ingress, Service & Endpoints", "Ingress, Service & Endpoints"),
    subtitle: l(
      "Định tuyến HTTP vào Pod và sửa lỗi lệch selector",
      "Routing HTTP traffic to Pods and fixing selector mismatches",
    ),
    overview: l(
      "Ingress nhận request HTTP theo host và path rồi chuyển tới Service. Service chỉ đưa Pod vào danh sách Endpoints khi selector khớp với label của Pod đang Running.",
      "Ingress routes HTTP requests by host and path to a Service. The Service only adds a Running Pod to its Endpoints when its selector matches the Pod's labels.",
    ),
    concepts: [
      {
        term: "Service",
        explain: l(
          "Tạo địa chỉ ổn định trước nhóm Pod; tự cân bằng tải tới các Pod khớp selector.",
          "Provides a stable virtual address in front of a set of Pods matched by its selector.",
        ),
      },
      {
        term: "Endpoints",
        explain: l(
          "Danh sách các Pod Running đang nhận lưu lượng từ Service. Khi lệch selector, Endpoints rỗng và Service trả về 503.",
          "The list of Running Pods backing a Service. A selector mismatch leaves Endpoints empty and triggers 503.",
        ),
      },
      {
        term: "Ingress",
        explain: l(
          "Định tuyến lưu lượng HTTP từ ngoài cluster vào Service theo host (shop.local) và path (/shop).",
          "Routes external HTTP traffic to a backend Service based on host (shop.local) and path (/shop).",
        ),
      },
    ],
    steps: [
      {
        title: l("Gửi HTTP request tới /shop", "Send an HTTP request to /shop"),
        body: l(
          "Bấm Gửi HTTP request: request đi qua shop-ingress tới shop-svc rồi báo lỗi 503 vì chưa có Endpoints.",
          "Click Send HTTP request: traffic reaches shop-ingress and shop-svc, then fails with 503 because there are no Endpoints.",
        ),
        action: "send-request",
        actionLabel: l("Gửi HTTP request", "Send HTTP request"),
      },
      {
        title: l("Đối chiếu selector với label Pod", "Compare selector with Pod labels"),
        body: l(
          "Xem Service shop-svc đang đặt selector app: shop-v2, trong khi Pod của Deployment shop mang label app: shop.",
          "Inspect Service shop-svc: its selector is app: shop-v2, while Pods from Deployment shop carry label app: shop.",
        ),
      },
      {
        title: l("Sửa selector và gửi lại request", "Fix the selector and retry"),
        body: l(
          "Đổi selector của shop-svc thành app: shop, bấm Lưu & chạy, rồi bấm Gửi lại HTTP request để thấy request đi tới được Pod.",
          "Change shop-svc's selector to app: shop, click Save & run, then send the HTTP request again to see traffic reach a Pod.",
        ),
        action: "send-request",
        actionLabel: l("Gửi lại HTTP request", "Retry HTTP request"),
      },
    ],
    challenge: {
      goal: l(
        "Sửa selector của Service shop-svc để có ít nhất 2 Endpoints là Pod Running.",
        "Fix Service shop-svc's selector so it has at least 2 healthy Running Pod Endpoints.",
      ),
      hint: l(
        "Trong Service shop-svc, đổi spec.selector.app từ shop-v2 thành shop cho khớp label của Pod shop, rồi bấm Lưu & chạy.",
        "In Service shop-svc, change spec.selector.app from shop-v2 to shop to match the shop Pod label, then click Save & run.",
      ),
      verify: (state: K8sClusterState, lastTrace: TrafficTrace | null) => {
        const svc = state.items.find(
          (item) => item.kind === "Service" && item.name === "shop-svc" && item.namespace === "default",
        );
        if (!svc) {
          return {
            passed: false,
            message: l(
              "Thiếu Service shop-svc trong namespace default.",
              "Service shop-svc is missing in namespace default.",
            ),
          };
        }
        const endpoints = svc.endpoints?.length ?? 0;
        if (endpoints < 2) {
          return {
            passed: false,
            message: l(
              `Service shop-svc mới có ${endpoints}/2 Endpoints. Kiểm tra spec.selector của shop-svc có khớp label app: shop trên Pod không.`,
              `Service shop-svc has ${endpoints}/2 Endpoints. Check that shop-svc's spec.selector matches Pod label app: shop.`,
            ),
          };
        }
        const httpOk = lastTrace?.kind === "http" && lastTrace.ok;
        return {
          passed: true,
          message: httpOk
            ? l(
                `Đạt: shop-svc có ${endpoints} Endpoints sẵn sàng và HTTP request trả về 200 OK.`,
                `Passed: shop-svc has ${endpoints} ready Endpoints and the HTTP request returned 200 OK.`,
              )
            : l(
                `Đạt: shop-svc đã khớp ${endpoints} Endpoints. Bấm Gửi HTTP request để kiểm tra phản hồi 200 OK qua Ingress → Service → Pod.`,
                `Passed: shop-svc matched ${endpoints} Endpoints. Click Send HTTP request to confirm 200 OK along Ingress → Service → Pod.`,
              ),
        };
      },
      solutionManifests: LESSON_3_SOLUTION,
    },
    initialManifests: LESSON_3_INITIAL,
    initialNodes: STANDARD_TWO_NODES,
    actions: ["send-request", "apply-trace"],
    httpCheck: LESSON_3_HTTP_CHECK,
  },

  {
    id: "scheduling",
    order: 4,
    title: l("Lập lịch Pod, CPU/RAM & taint", "Pod Scheduling, CPU/RAM & Taints"),
    subtitle: l(
      "nodeSelector, requests/limits và taint/toleration trên Node GPU",
      "nodeSelector, requests/limits, and taint/toleration on a GPU Node",
    ),
    overview: l(
      "Scheduler chọn Node theo tài nguyên còn trống (so với requests), nodeSelector và quy tắc taint/toleration. Vì worker-2 có taint dedicated=gpu:NoSchedule nên ml-worker đang ở trạng thái Pending.",
      "The Scheduler places Pods using available requests capacity, nodeSelector labels, and taint/toleration rules. Because worker-2 has taint dedicated=gpu:NoSchedule, ml-worker starts Pending.",
    ),
    concepts: [
      {
        term: "requests & limits",
        explain: l(
          "requests là mức CPU/RAM Scheduler đặt chỗ khi lập lịch; limits là trần tài nguyên container được dùng.",
          "requests reserve CPU/RAM for scheduling; limits cap the maximum resources a container can consume.",
        ),
      },
      {
        term: "nodeSelector",
        explain: l(
          "Giới hạn Pod chỉ chạy trên các Node có đủ label yêu cầu.",
          "Restricts a Pod to Nodes carrying all required labels.",
        ),
      },
      {
        term: "taint & toleration",
        explain: l(
          "Node gắn taint để không nhận các Pod thường; Scheduler chỉ gán Pod vào Node đó khi Pod khai báo toleration khớp.",
          "A Node taint repels Pods unless the Pod declares a matching toleration.",
        ),
      },
      {
        term: "Cordoned",
        explain: l(
          "Khi đánh dấu Node là unschedulable (cordon/drain), Scheduler ngừng xếp Pod mới lên Node đó để bảo trì.",
          "When a Node is marked unschedulable (cordoned/drained), the Scheduler stops placing new Pods on it.",
        ),
      },
    ],
    steps: [
      {
        title: l("Xem lý do ml-worker ở trạng thái Pending", "Inspect why ml-worker is Pending"),
        body: l(
          "Bấm vào Pod ml-worker đang ở khu Pending để xem sự kiện FailedScheduling: worker-2 khớp label accelerator: gpu nhưng có taint dedicated=gpu:NoSchedule.",
          "Click the Pending ml-worker Pod to read the FailedScheduling event: worker-2 matches accelerator: gpu but carries taint dedicated=gpu:NoSchedule.",
        ),
      },
      {
        title: l("Thêm tolerations vào Deployment ml-worker", "Add tolerations to Deployment ml-worker"),
        body: l(
          "Trong spec.template.spec của ml-worker, thêm tolerations với key: dedicated, operator: Equal, value: gpu, effect: NoSchedule rồi bấm Lưu & chạy.",
          "Under ml-worker's spec.template.spec, add tolerations for key: dedicated, operator: Equal, value: gpu, effect: NoSchedule, then click Save & run.",
        ),
      },
      {
        title: l("Quan sát CPU/RAM trên worker-2", "Watch CPU/RAM bars on worker-2"),
        body: l(
          "Khi ml-worker chuyển sang Running trên worker-2, thanh CPU/RAM của worker-2 tăng lên 1000m/1024Mi và số Pod Pending về 0.",
          "Once ml-worker is Running on worker-2, worker-2's CPU/RAM bars reflect 1000m/1024Mi used and Pending Pods drop to 0.",
        ),
        action: "apply-trace",
        actionLabel: l("Chạy luồng apply", "Trace apply flow"),
      },
      {
        title: l("Thử bảo trì Node bằng Drain / Uncordon", "Try Drain / Uncordon maintenance"),
        body: l(
          "Bấm Drain Node để chuyển Node sang Cordoned và xem Scheduler ngừng xếp Pod mới, sau đó bấm Uncordon Node để mở lại.",
          "Click Drain Node to cordon a Node and see the Scheduler stop placing new Pods on it, then click Uncordon Node to re-enable it.",
        ),
        action: "drain-node",
        actionLabel: l("Drain Node", "Drain Node"),
      },
    ],
    challenge: {
      goal: l(
        "Thêm tolerations khớp cho ml-worker để Pod ml-worker chuyển sang Running trên worker-2 và không còn Pod Pending.",
        "Add matching tolerations to ml-worker so it runs on worker-2 with 0 Pending Pods.",
      ),
      hint: l(
        "Giữ nguyên taint trên worker-2; thêm khối tolerations (key: dedicated, operator: Equal, value: gpu, effect: NoSchedule) vào spec.template.spec của ml-worker rồi bấm Lưu & chạy.",
        "Keep the taint on worker-2; add tolerations (key: dedicated, operator: Equal, value: gpu, effect: NoSchedule) to ml-worker's spec.template.spec and save.",
      ),
      verify: (state: K8sClusterState, _lastTrace: TrafficTrace | null) => {
        const worker2 = state.nodes.find((n) => n.name === "worker-2");
        const keepsTaint = Boolean(
          worker2?.taints.some(
            (t) => t.key === "dedicated" && t.value === "gpu" && t.effect === "NoSchedule",
          ),
        );
        if (!keepsTaint) {
          return {
            passed: false,
            message: l(
              "Giữ nguyên taint dedicated=gpu:NoSchedule trên worker-2 và xử lý bằng tolerations trong Deployment ml-worker.",
              "Keep taint dedicated=gpu:NoSchedule on worker-2 and solve it by adding tolerations on Deployment ml-worker.",
            ),
          };
        }
        const mlPods = podsOwnedByDeployment(state, "ml-worker");
        const runningOnGpu = mlPods.filter((p) => p.phase === "Running" && p.nodeName === "worker-2");
        if (runningOnGpu.length === 0) {
          return {
            passed: false,
            message: l(
              "Pod ml-worker chưa ở trạng thái Running trên worker-2. Thêm tolerations khớp taint dedicated=gpu:NoSchedule rồi lưu lại.",
              "ml-worker is not Running on worker-2 yet. Add tolerations matching dedicated=gpu:NoSchedule and save.",
            ),
          };
        }
        if (state.stats.pendingPods > 0) {
          return {
            passed: false,
            message: l(
              `Cluster vẫn còn ${state.stats.pendingPods} Pod Pending. Kiểm tra xem có Node nào đang Cordoned không.`,
              `Cluster still has ${state.stats.pendingPods} Pending Pod(s). Check if any Node is Cordoned.`,
            ),
          };
        }
        return {
          passed: true,
          message: l(
            "Đạt: ml-worker đang Running trên worker-2 (GPU) và cluster không còn Pod Pending.",
            "Passed: ml-worker is Running on worker-2 (GPU) with 0 Pending Pods.",
          ),
        };
      },
      solutionManifests: LESSON_4_SOLUTION,
    },
    initialManifests: LESSON_4_INITIAL,
    initialNodes: SCHEDULING_NODES,
    actions: ["drain-node", "uncordon-node", "apply-trace"],
  },

  {
    id: "config-storage",
    order: 5,
    title: l("ConfigMap, Secret & PVC", "ConfigMap, Secret & PVC"),
    subtitle: l(
      "Tách cấu hình, dữ liệu nhạy cảm và lưu trữ bền vững khỏi container",
      "Decoupling configuration, secrets, and persistent storage from containers",
    ),
    overview: l(
      "Pod orders cần ConfigMap orders-config, Secret orders-secret và PVC orders-data để khởi động. Vì thiếu orders-config, cả 2 Pod đang báo lỗi CreateContainerConfigError.",
      "The orders Pods mount ConfigMap orders-config, Secret orders-secret, and PVC orders-data. Because orders-config is missing, both Pods fail with CreateContainerConfigError.",
    ),
    concepts: [
      {
        term: "ConfigMap",
        explain: l(
          "Lưu biến môi trường hoặc tệp cấu hình không nhạy cảm, tách biệt với image container.",
          "Stores non-sensitive environment variables or config files separately from container images.",
        ),
      },
      {
        term: "Secret",
        explain: l(
          "Lưu mật khẩu, token hoặc chứng chỉ cần bảo vệ khi gắn vào Pod.",
          "Holds sensitive values such as passwords, tokens, or certificates mounted into Pods.",
        ),
      },
      {
        term: "PVC",
        explain: l(
          "PersistentVolumeClaim yêu cầu dung lượng lưu trữ bền vững, giữ nguyên dữ liệu kể cả khi Pod khởi động lại hoặc bị thay thế.",
          "PersistentVolumeClaim requests durable storage whose data survives Pod restarts and replacements.",
        ),
      },
    ],
    steps: [
      {
        title: l("Xem nguyên nhân CreateContainerConfigError", "Inspect CreateContainerConfigError"),
        body: l(
          "Bấm vào một Pod orders màu đỏ: orders-secret và orders-data đã có sẵn, chỉ thiếu ConfigMap orders-config.",
          "Click a red orders Pod: orders-secret and orders-data are resolved, while ConfigMap orders-config is missing.",
        ),
      },
      {
        title: l("Tạo ConfigMap orders-config", "Create ConfigMap orders-config"),
        body: l(
          "Thêm một ConfigMap với metadata.name: orders-config trong namespace default vào cuối manifest (ngăn bằng ---) rồi bấm Lưu & chạy.",
          "Append a kind: ConfigMap named orders-config in namespace default to the manifests and click Save & run.",
        ),
        action: "apply-trace",
        actionLabel: l("Chạy luồng apply", "Trace apply flow"),
      },
      {
        title: l("Thử tự hồi phục cùng PVC", "Test self-healing with PVC"),
        body: l(
          "Sau khi 2 Pod orders chuyển sang Running, bấm Xóa Pod để thấy Pod thay thế vẫn gắn đúng PVC orders-data.",
          "Once both orders Pods are Running, click Kill Pod to verify the replacement Pod reattaches to PVC orders-data.",
        ),
        action: "kill-pod",
        actionLabel: l("Xóa Pod", "Kill Pod"),
      },
    ],
    challenge: {
      goal: l(
        "Khai báo ConfigMap orders-config trong namespace default để orders có 2 Pod Running và không còn Pod lỗi hay Pending.",
        "Define ConfigMap orders-config in namespace default so orders has 2 Running Pods and 0 Error/Pending Pods.",
      ),
      hint: l(
        "Thêm đoạn YAML ngăn bằng --- gồm apiVersion: v1, kind: ConfigMap, metadata: { name: orders-config, namespace: default } và mục data, rồi bấm Lưu & chạy.",
        "Add a YAML document after --- with apiVersion: v1, kind: ConfigMap, metadata: { name: orders-config, namespace: default } and a data map, then save.",
      ),
      verify: (state: K8sClusterState, _lastTrace: TrafficTrace | null) => {
        const cm = state.items.find(
          (item) =>
            item.kind === "ConfigMap" && item.name === "orders-config" && item.namespace === "default",
        );
        if (!cm) {
          return {
            passed: false,
            message: l(
              "Chưa có ConfigMap orders-config trong namespace default. Pod orders vẫn báo CreateContainerConfigError.",
              "ConfigMap orders-config is missing in namespace default. orders Pods remain in CreateContainerConfigError.",
            ),
          };
        }
        const runningOrders = podsOwnedByDeployment(state, "orders").filter((p) => p.phase === "Running");
        if (runningOrders.length < 2 || state.stats.errorPods > 0 || state.stats.pendingPods > 0) {
          return {
            passed: false,
            message: l(
              `orders mới có ${runningOrders.length}/2 Pod Running (Error: ${state.stats.errorPods}, Pending: ${state.stats.pendingPods}). Kiểm tra lại Secret và PVC.`,
              `orders has ${runningOrders.length}/2 Running Pods (Error: ${state.stats.errorPods}, Pending: ${state.stats.pendingPods}). Check Secret and PVC mounts.`,
            ),
          };
        }
        return {
          passed: true,
          message: l(
            "Đạt: ConfigMap orders-config đã sẵn sàng, 2 Pod orders đang Running và không còn lỗi cấu hình.",
            "Passed: ConfigMap orders-config is present, both orders Pods are Running, and 0 Pods have errors.",
          ),
        };
      },
      solutionManifests: LESSON_5_SOLUTION,
    },
    initialManifests: LESSON_5_INITIAL,
    initialNodes: STANDARD_TWO_NODES,
    actions: ["apply-trace", "kill-pod"],
  },

  {
    id: "security",
    order: 6,
    title: l("NetworkPolicy & RBAC", "NetworkPolicy & RBAC"),
    subtitle: l(
      "Kiểm soát lưu lượng mạng, quyền gọi API và chuyển sang thử với Kyverno",
      "Controlling pod traffic, API permissions, and bridging to Kyverno",
    ),
    overview: l(
      "NetworkPolicy giới hạn kết nối giữa các Pod, còn RBAC kiểm soát ServiceAccount nào được gọi API Server. Hiện deny-all đang chặn frontend gọi db-svc và ServiceAccount viewer chưa có RoleBinding tới pod-reader.",
      "NetworkPolicy restricts pod-to-pod traffic, while RBAC controls which ServiceAccounts can call the API Server. Right now deny-all blocks frontend from db-svc, and ServiceAccount viewer lacks a RoleBinding to pod-reader.",
    ),
    concepts: [
      {
        term: "NetworkPolicy",
        explain: l(
          "Tường lửa mức Pod. Khi một NetworkPolicy chọn Pod với policyTypes: [Ingress] mà không có rule mở, mọi kết nối vào Pod đó đều bị chặn.",
          "Pod-level firewall. Selecting a Pod with policyTypes: [Ingress] and empty ingress rules blocks all inbound connections.",
        ),
      },
      {
        term: "ServiceAccount",
        explain: l(
          "Danh tính của workload trong namespace khi gửi yêu cầu tới API Server.",
          "Identity used by workloads in a namespace when authenticating to the API Server.",
        ),
      },
      {
        term: "Role & RoleBinding",
        explain: l(
          "Role liệt kê quyền trên tài nguyên (ví dụ get pods); RoleBinding gán Role đó cho một ServiceAccount cụ thể.",
          "A Role defines permissions on resources (such as get pods); a RoleBinding grants that Role to a ServiceAccount.",
        ),
      },
      {
        term: "Kyverno Policy",
        explain: l(
          "Kiểm tra, sửa tự động hoặc chặn manifest ngay lúc tạo trên API Server. Bấm Thử với Kyverno để kiểm thử bộ manifest này.",
          "Validates, mutates, or denies manifests at admission time on the API Server. Use Try in Kyverno to test these manifests.",
        ),
      },
    ],
    steps: [
      {
        title: l("Thử lưu lượng frontend → db-svc", "Test frontend → db-svc traffic"),
        body: l(
          "Bấm Thử lưu lượng Pod: NetworkPolicy deny-all chặn kết nối từ frontend tới db-svc.",
          "Click Test Pod traffic: NetworkPolicy deny-all blocks traffic from frontend to db-svc.",
        ),
        action: "pod-traffic",
        actionLabel: l("Thử lưu lượng Pod", "Test Pod traffic"),
      },
      {
        title: l("Kiểm tra quyền RBAC của viewer", "Check RBAC for viewer"),
        body: l(
          "Bấm Kiểm tra RBAC: API Server từ chối quyền get pods vì ServiceAccount viewer chưa có RoleBinding.",
          "Click Check RBAC: the API Server denies get pods because ServiceAccount viewer has no RoleBinding.",
        ),
        action: "check-rbac",
        actionLabel: l("Kiểm tra RBAC", "Check RBAC"),
      },
      {
        title: l("Mở NetworkPolicy và thêm RoleBinding", "Allow ingress and add RoleBinding"),
        body: l(
          "Thêm NetworkPolicy cho phép Pod mang label app: frontend gọi postgres (cổng 5432) và thêm RoleBinding gán Role pod-reader cho ServiceAccount viewer, rồi bấm Lưu & chạy.",
          "Add a NetworkPolicy allowing Pods with label app: frontend to reach postgres (port 5432), plus a RoleBinding binding ServiceAccount viewer to Role pod-reader, then save.",
        ),
      },
      {
        title: l("Chạy lại kiểm tra và thử với Kyverno", "Re-verify and open in Kyverno"),
        body: l(
          "Bấm lại Thử lưu lượng Pod và Kiểm tra RBAC để xác nhận cả hai đều đạt, sau đó bấm Thử với Kyverno trên thanh công cụ để kiểm thử bằng Kyverno policy.",
          "Re-run Test Pod traffic and Check RBAC to confirm both pass, then click Try in Kyverno in the toolbar to test admission policies.",
        ),
        action: "pod-traffic",
        actionLabel: l("Thử lại lưu lượng", "Re-test traffic"),
      },
    ],
    challenge: {
      goal: l(
        "Cho phép Pod frontend gọi postgres bằng NetworkPolicy và thêm RoleBinding gán Role pod-reader cho ServiceAccount viewer.",
        "Allow frontend Pods to reach postgres via NetworkPolicy and add a RoleBinding granting Role pod-reader to ServiceAccount viewer.",
      ),
      hint: l(
        "Thêm NetworkPolicy chọn app: postgres với ingress.from.podSelector.matchLabels: { app: frontend }, và RoleBinding trỏ subjects tới ServiceAccount viewer với roleRef là Role pod-reader.",
        "Add a NetworkPolicy selecting app: postgres with ingress.from.podSelector.matchLabels: { app: frontend }, and a RoleBinding linking ServiceAccount viewer to Role pod-reader.",
      ),
      verify: (state: K8sClusterState, _lastTrace: TrafficTrace | null) => {
        const hasNetPol = state.items.some(
          (item) => item.kind === "NetworkPolicy" && item.namespace === "default",
        );
        const traffic = simulatePodTraffic(state, LESSON_6_TRAFFIC_CHECK);
        const rbac = evaluateRbac(state, LESSON_6_RBAC_CHECK);

        if (!hasNetPol) {
          return {
            passed: false,
            message: l(
              "Không xóa hết NetworkPolicy. Giữ tường lửa cho postgres và thêm rule ingress cho phép app: frontend.",
              "Do not delete all NetworkPolicies. Keep protection on postgres and add an ingress rule allowing app: frontend.",
            ),
          };
        }
        if (!traffic.ok && !rbac.ok) {
          return {
            passed: false,
            message: l(
              "Cả hai mục đều chưa đạt: frontend vẫn bị chặn khi gọi db-svc và ServiceAccount viewer chưa có quyền get pods.",
              "Both checks still fail: frontend is blocked from db-svc and ServiceAccount viewer cannot get pods.",
            ),
          };
        }
        if (!traffic.ok) {
          return {
            passed: false,
            message: l(
              "RBAC đã đạt, nhưng lưu lượng frontend → db-svc vẫn bị NetworkPolicy chặn. Thêm rule ingress cho label app: frontend.",
              "RBAC passed, but frontend → db-svc traffic is still blocked by NetworkPolicy. Add an ingress rule for app: frontend.",
            ),
          };
        }
        if (!rbac.ok) {
          return {
            passed: false,
            message: l(
              "NetworkPolicy đã đạt, nhưng ServiceAccount viewer vẫn bị từ chối get pods. Thêm RoleBinding gán Role pod-reader cho viewer.",
              "NetworkPolicy passed, but ServiceAccount viewer is still denied get pods. Add a RoleBinding linking viewer to Role pod-reader.",
            ),
          };
        }
        return {
          passed: true,
          message: l(
            "Đạt: frontend đã kết nối được db-svc qua NetworkPolicy và ServiceAccount viewer có quyền get pods.",
            "Passed: frontend reaches db-svc under NetworkPolicy and ServiceAccount viewer is authorized to get pods.",
          ),
        };
      },
      solutionManifests: LESSON_6_SOLUTION,
    },
    initialManifests: LESSON_6_INITIAL,
    initialNodes: STANDARD_TWO_NODES,
    actions: ["pod-traffic", "check-rbac"],
    podTrafficCheck: LESSON_6_TRAFFIC_CHECK,
    rbacCheck: LESSON_6_RBAC_CHECK,
  },
];
