// Versioned support-matrix fixtures for the browser simulator.
// Expected outcomes mirror Kyverno CLI v1.13.x admission semantics for
// kyverno.io/v1 and policies.kyverno.io/v1: Enforce rejects, Audit reports,
// Warn warns, and mutate runs before validate. The static app evaluates
// these locally and never requires the CLI at runtime.
import type { Outcome, RuleStatus } from "@/lib/kyverno/types";

export interface MatrixCase {
  name: string;
  policy: string;
  resources: string;
  context?: string;
  /** Expected outcome of the first (only) resource in the fixture. */
  outcome: Outcome;
  /** Expected status of the first matching rule result, when asserted. */
  ruleStatus?: RuleStatus;
  /** True when the run must be marked incomplete (unsupported rule present). */
  incomplete?: boolean;
}

const POD = `apiVersion: v1
kind: Pod
metadata:
  name: web
  namespace: shop
spec:
  containers:
    - name: app
      image: nginx:latest
`;

const header = (action: string, body: string) => `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: matrix
spec:
  validationFailureAction: ${action}
  rules:
${body}`;

export const MATRIX: MatrixCase[] = [
  {
    name: "enforce-deny-blocks",
    policy: header(
      "Enforce",
      `    - name: require-tag
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: missing label
        pattern:
          metadata:
            labels:
              team: "?*"
`,
    ),
    resources: POD,
    outcome: "blocked",
    ruleStatus: "fail",
  },
  {
    name: "audit-reports",
    policy: header(
      "Audit",
      `    - name: require-tag
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: missing label
        pattern:
          metadata:
            labels:
              team: "?*"
`,
    ),
    resources: POD,
    outcome: "audited",
    ruleStatus: "fail",
  },
  {
    name: "warn-warns",
    policy: header(
      "Warn",
      `    - name: require-tag
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: missing label
        pattern:
          metadata:
            labels:
              team: "?*"
`,
    ),
    resources: POD,
    outcome: "warned",
    ruleStatus: "fail",
  },
  {
    name: "mutate-runs-before-validate",
    policy: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: matrix
spec:
  rules:
    - name: add-team
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchStrategicMerge:
          metadata:
            labels:
              team: platform
    - name: require-tag
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: missing label
        pattern:
          metadata:
            labels:
              team: "?*"
`,
    resources: POD,
    outcome: "passed",
    ruleStatus: "mutated",
  },
  {
    name: "unsupported-mutate-is-not-a-pass",
    policy: `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: matrix
spec:
  rules:
    - name: json-patch
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchesJson6902:
          - path: /metadata/labels/team
            op: add
            value: platform
`,
    resources: POD,
    outcome: "unknown",
    ruleStatus: "error",
    incomplete: true,
  },
];
