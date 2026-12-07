import type { L } from "./types";

const l = (vi: string, en: string): L => ({ vi, en });

export interface Template {
  id: string;
  title: L;
  desc: L;
  yaml: string;
}

export const TEMPLATES: Template[] = [
  {
    id: "pss-capabilities",
    title: l("PSS: giới hạn capabilities (CEL, Deny)", "PSS: restrict capabilities (CEL, Deny)"),
    desc: l("ValidatingPolicy chặn trong namespace kyverno-demo.", "ValidatingPolicy that denies inside namespace kyverno-demo."),
    yaml: `apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: pss-capabilities
spec:
  validationActions: [Deny]
  matchConstraints:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: kyverno-demo
    resourceRules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["pods"]
  variables:
    - name: allContainers
      expression: "object.spec.containers + (has(object.spec.initContainers) ? object.spec.initContainers : [])"
  validations:
    - message: "Only capabilities from the PSS safe set may be added."
      expression: "variables.allContainers.all(c, !has(c.securityContext) || !has(c.securityContext.capabilities) || !has(c.securityContext.capabilities.add) || c.securityContext.capabilities.add.all(cap, cap in ['AUDIT_WRITE','CHOWN','DAC_OVERRIDE','FOWNER','FSETID','KILL','MKNOD','NET_BIND_SERVICE','SETFCAP','SETGID','SETPCAP','SETUID','SYS_CHROOT']))"
`,
  },
  {
    id: "disallow-latest",
    title: l("Chặn image :latest (Enforce)", "Block :latest images (Enforce)"),
    desc: l("ClusterPolicy validate, từ chối request vi phạm.", "ClusterPolicy validate that rejects violating requests."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: disallow-latest-tag
spec:
  background: true
  rules:
    - name: require-image-tag
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        failureAction: Enforce
        message: "Images must use an explicit tag other than :latest."
        pattern:
          spec:
            containers:
              - image: "*:* & !*:latest"
`,
  },
  {
    id: "require-label",
    title: l("Ghi nhận Pod thiếu label team (Audit)", "Report Pods missing the team label (Audit)"),
    desc: l("Vẫn cho chạy, vi phạm vào PolicyReport.", "Still admitted; violations go to a PolicyReport."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-team-label
spec:
  background: true
  rules:
    - name: require-team-label
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        failureAction: Audit
        message: "The label 'team' is required."
        pattern:
          metadata:
            labels:
              team: "?*"
`,
  },
  {
    id: "mutate-defaults",
    title: l("Tự thêm label và requests (Mutate)", "Add a label and requests (Mutate)"),
    desc: l("Sửa Pod thiếu cấu hình thay vì từ chối.", "Fixes incomplete Pods instead of rejecting them."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: add-defaults
spec:
  rules:
    - name: add-team-label
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchStrategicMerge:
          metadata:
            labels:
              +(team): platform
    - name: add-default-requests
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchStrategicMerge:
          spec:
            containers:
              - (name): "?*"
                resources:
                  requests:
                    +(cpu): 100m
                    +(memory): 128Mi
`,
  },
  {
    id: "generate-defaults",
    title: l("Namespace tự có NetworkPolicy và quota (Generate)", "NetworkPolicy and quota per namespace (Generate)"),
    desc: l("Tạo thêm tài nguyên khi có Namespace.", "Creates extra resources for each Namespace."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: namespace-defaults
spec:
  rules:
    - name: default-deny
      match:
        any:
          - resources:
              kinds: [Namespace]
      generate:
        apiVersion: networking.k8s.io/v1
        kind: NetworkPolicy
        name: default-deny
        namespace: "{{request.object.metadata.name}}"
        synchronize: true
        data:
          spec:
            podSelector: {}
            policyTypes: [Ingress, Egress]
    - name: default-quota
      match:
        any:
          - resources:
              kinds: [Namespace]
              selector:
                matchLabels:
                  env: prod
      generate:
        apiVersion: v1
        kind: ResourceQuota
        name: default-quota
        namespace: "{{request.object.metadata.name}}"
        synchronize: true
        data:
          spec:
            hard:
              pods: "20"
`,
  },
  {
    id: "verify-images",
    title: l("Chỉ chạy image đã ký (VerifyImages)", "Run only signed images (VerifyImages)"),
    desc: l("Image đã ký khai báo ở tab Context.", "Signed images are listed in the Context tab."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: verify-image-signatures
spec:
  rules:
    - name: verify-signature
      match:
        any:
          - resources:
              kinds: [Pod]
      verifyImages:
        - imageReferences: ["*"]
          failureAction: Enforce
          attestors:
            - entries:
                - keys:
                    publicKeys: |-
                      -----BEGIN PUBLIC KEY-----
                      <cosign.pub>
                      -----END PUBLIC KEY-----
`,
  },
  {
    id: "pod-baseline",
    title: l("Bộ cơ bản: sửa, chặn và ghi nhận", "Baseline: fix, block and report"),
    desc: l("Mutate + Enforce + Audit trong một policy.", "Mutate + Enforce + Audit in one policy."),
    yaml: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: pod-baseline
spec:
  rules:
    - name: default-run-as-non-root
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchStrategicMerge:
          spec:
            securityContext:
              +(runAsNonRoot): true
    - name: disallow-privileged
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        failureAction: Enforce
        message: "Privileged containers are not allowed."
        pattern:
          spec:
            containers:
              - =(securityContext):
                  =(privileged): "false"
    - name: require-limits
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        failureAction: Audit
        message: "CPU and memory limits are required."
        pattern:
          spec:
            containers:
              - resources:
                  limits:
                    memory: "?*"
                    cpu: "?*"
`,
  },
];

const pod = (
  ns: string,
  name: string,
  image: string,
  extra: { labels?: string; pod?: string; container?: string } = {},
) => `---
apiVersion: v1
kind: Pod
metadata:
  name: ${name}
  namespace: ${ns}
  labels: { app: ${name}${extra.labels ? `, ${extra.labels}` : ""} }
spec:${extra.pod ? `\n  ${extra.pod}` : ""}
  containers:
    - name: ${name}
      image: ${image}${extra.container ? `\n      ${extra.container.split("\n").join("\n      ")}` : ""}
`;

const LIMITS = "resources: { limits: { cpu: 500m, memory: 256Mi } }";
const NS = (name: string, labels: string) => `---
apiVersion: v1
kind: Namespace
metadata:
  name: ${name}
  labels: { ${labels} }
`;

/** A small cluster with a deliberate mix of clean and risky workloads. */
export const SAMPLE_RESOURCES = [
  NS("kyverno-demo", "env: demo"),
  pod("kyverno-demo", "web", "ghcr.io/acme/web:1.4.2", {
    labels: "team: storefront",
    pod: "securityContext: { runAsNonRoot: true }",
    container: `securityContext: { capabilities: { add: [NET_BIND_SERVICE] } }\n${LIMITS}`,
  }),
  pod("kyverno-demo", "net-debug", "nicolaka/netshoot:latest", {
    container: "securityContext: { capabilities: { add: [NET_ADMIN, NET_RAW] } }",
  }),
  pod("kyverno-demo", "legacy-agent", "registry.internal/agent:2.1", {
    labels: "team: infra",
    pod: "hostNetwork: true",
    container: `securityContext: { privileged: true, capabilities: { add: [SYS_ADMIN] } }\n${LIMITS}`,
  }),
  pod("kyverno-demo", "batch", "ghcr.io/acme/batch:0.9.0", { labels: "team: data" }),
  NS("shop", "env: prod, team: storefront"),
  pod("shop", "cart", "ghcr.io/acme/cart:3.2.0", {
    labels: "team: storefront",
    pod: "securityContext: { runAsNonRoot: true }",
    container: LIMITS,
  }),
  pod("shop", "catalog", "ghcr.io/acme/catalog:latest", { labels: "team: storefront" }),
  pod("shop", "search", "docker.io/library/elasticsearch:8.13.0", {
    container: `securityContext: { capabilities: { add: [SYS_RESOURCE] } }\n${LIMITS}`,
  }),
  `---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout
  namespace: shop
  labels: { app: checkout, team: storefront }
spec:
  replicas: 3
  selector: { matchLabels: { app: checkout } }
  template:
    metadata:
      labels: { app: checkout, team: storefront }
    spec:
      securityContext: { runAsNonRoot: true }
      containers:
        - name: checkout
          image: ghcr.io/acme/checkout:2.0.1
          ${LIMITS}
`,
  NS("payments", "env: prod, pci: 'true'"),
  pod("payments", "ledger", "ghcr.io/acme/ledger:5.1.0", {
    labels: "team: payments",
    pod: "securityContext: { runAsNonRoot: true }",
    container: LIMITS,
  }),
  pod("payments", "fraud-scan", "python:3.12", { container: LIMITS }),
  pod("payments", "tmp-shell", "busybox", {
    container: "securityContext: { privileged: true }",
  }),
]
  .join("")
  .replace(/^---\n/, "");

export const SAMPLE_CONTEXT = `# Images that count as signed when a verifyImages rule checks them.
signedImages:
  - ghcr.io/acme/*
`;
