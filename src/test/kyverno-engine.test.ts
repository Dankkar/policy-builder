import { describe, expect, it } from "vitest";
import { computeScore, filterPolicyDocs, listPolicies, runEngine } from "@/lib/kyverno/engine";
import { matchPattern } from "@/lib/kyverno/pattern";
import { SAMPLE_CONTEXT, SAMPLE_RESOURCES, TEMPLATES } from "@/lib/kyverno/samples";
import type { Evaluation } from "@/lib/kyverno/types";

const template = (id: string) => TEMPLATES.find((t) => t.id === id)?.yaml ?? "";
const run = (policy: string): Evaluation => {
  const out = runEngine({ policy, resources: SAMPLE_RESOURCES, context: SAMPLE_CONTEXT });
  if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
  return out.evaluation;
};
const outcome = (e: Evaluation, id: string) => e.resources.find((r) => r.id === id)?.outcome;

// The policy the project owner pasted: PSS capabilities, Deny, only inside kyverno-demo.
const PASTED = `# Homelab PSS Enforce (kyverno-demo ONLY)
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: vinsoc-pss-demo-capabilities
spec:
  validationActions: [Deny]
  failurePolicy: Fail
  evaluation:
    admission:
      enabled: true
    background:
      enabled: true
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
      expression: "object.spec.containers + (has(object.spec.initContainers) ? object.spec.initContainers : []) + (has(object.spec.ephemeralContainers) ? object.spec.ephemeralContainers : [])"
  validations:
    - message: "Only capabilities from the PSS safe set may be added via capabilities.add."
      expression: "variables.allContainers.all(c, !has(c.securityContext) || !has(c.securityContext.capabilities) || !has(c.securityContext.capabilities.add) || c.securityContext.capabilities.add.all(cap, cap in ['AUDIT_WRITE','CHOWN','DAC_OVERRIDE','FOWNER','FSETID','KILL','MKNOD','NET_BIND_SERVICE','SETFCAP','SETGID','SETPCAP','SETUID','SYS_CHROOT']))"
`;

describe("Kyverno engine", () => {
  it("a pasted CEL ValidatingPolicy with Deny blocks only violating Pods in its namespace", () => {
    const e = run(PASTED);
    expect(outcome(e, "Pod/kyverno-demo/net-debug")).toBe("blocked");
    expect(outcome(e, "Pod/kyverno-demo/legacy-agent")).toBe("blocked");
    expect(outcome(e, "Pod/kyverno-demo/web")).toBe("passed");
    expect(outcome(e, "Pod/kyverno-demo/batch")).toBe("passed");
    // SYS_RESOURCE is outside the safe set, but the Pod lives in another namespace.
    expect(outcome(e, "Pod/shop/search")).toBe("unmatched");
    expect(e.resources.find((r) => r.id === "Pod/kyverno-demo/net-debug")?.results[0]?.message.en).toContain(
      "PSS safe set",
    );
  });

  it("validationActions [Audit] admits the Pod and reports it instead", () => {
    const e = run(PASTED.replace("[Deny]", "[Audit]"));
    expect(outcome(e, "Pod/kyverno-demo/net-debug")).toBe("audited");
    expect(e.score.blocked).toBe(0);
  });

  it("Enforce blocks and Audit reports for ClusterPolicy patterns", () => {
    const enforce = run(template("disallow-latest"));
    expect(outcome(enforce, "Pod/shop/catalog")).toBe("blocked");
    expect(outcome(enforce, "Pod/payments/tmp-shell")).toBe("blocked");
    expect(outcome(enforce, "Pod/shop/cart")).toBe("passed");
    const audit = run(template("require-label"));
    expect(outcome(audit, "Pod/payments/fraud-scan")).toBe("audited");
  });

  it("applies Pod rules to a Deployment's pod template", () => {
    expect(outcome(run(template("disallow-latest")), "Deployment/shop/checkout")).toBe("passed");
  });

  it("mutate runs before validate and generate fires per Namespace", () => {
    const base = run(template("pod-baseline"));
    const shell = base.resources.find((r) => r.id === "Pod/payments/tmp-shell");
    expect(shell?.mutated).toBe(true);
    expect(shell?.outcome).toBe("blocked");
    const gen = run(template("generate-defaults"));
    expect(gen.resources.find((r) => r.id === "Namespace//shop")?.generated.map((g) => g.kind)).toEqual([
      "NetworkPolicy",
      "ResourceQuota",
    ]);
    expect(gen.resources.find((r) => r.id === "Namespace//kyverno-demo")?.generated.map((g) => g.kind)).toEqual([
      "NetworkPolicy",
    ]);
  });

  it("verifyImages blocks images that are not listed as signed", () => {
    const e = run(template("verify-images"));
    expect(outcome(e, "Pod/payments/fraud-scan")).toBe("blocked");
    expect(outcome(e, "Pod/payments/ledger")).toBe("passed");
  });

  it("score is the share of in-scope resources with no violation", () => {
    expect(
      computeScore([
        { outcome: "passed" },
        { outcome: "passed" },
        { outcome: "passed" },
        { outcome: "blocked" },
        { outcome: "unmatched" },
      ]).value,
    ).toBe(75);
    expect(computeScore([{ outcome: "unmatched" }]).value).toBeNull();
    expect(run(PASTED).score.value).toBe(50);
  });

  it("reports YAML errors instead of results", () => {
    const out = runEngine({ policy: "kind: [oops", resources: SAMPLE_RESOURCES, context: SAMPLE_CONTEXT });
    expect(out.ok).toBe(false);
  });

  it("deselecting a policy document removes its findings after rerun", () => {
    const two = `${template("disallow-latest")}
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: extra-rule
spec:
  validationFailureAction: Enforce
  rules:
    - name: require-team
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: team label required
        pattern:
          metadata:
            labels:
              team: "?*"
`;
    const both = run(two);
    expect(both.policies.map((p) => p.name)).toContain("extra-rule");
    const filteredYaml = filterPolicyDocs(two, new Set(["ClusterPolicy/extra-rule"]));
    expect(listPolicies(two).map((p) => p.name)).toContain("extra-rule");
    const filtered = run(filteredYaml);
    expect(filtered.policies.map((p) => p.name)).not.toContain("extra-rule");
    const cart = filtered.resources.find((r) => r.id === "Pod/shop/cart");
    expect(cart?.results.some((r) => r.policy === "extra-rule")).toBe(false);
  });

  it("warns when two input documents share a resource identity", () => {
    const dup = `${SAMPLE_RESOURCES}
---
apiVersion: v1
kind: Pod
metadata:
  name: cart
  namespace: shop
spec:
  containers:
    - image: nginx:1.2
`;
    const out = runEngine({ policy: template("disallow-latest"), resources: dup, context: SAMPLE_CONTEXT });
    if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
    expect(out.evaluation.warnings.some((w) => w.en.includes("Pod/shop/cart") && w.en.includes("2 times"))).toBe(true);
  });

  it("understands Kyverno pattern anchors and operators", () => {
    const pod = { spec: { containers: [{ image: "nginx:1.2", securityContext: { privileged: true } }] } };
    expect(matchPattern(pod, { spec: { containers: [{ image: "*:* & !*:latest" }] } }).ok).toBe(true);
    expect(
      matchPattern(pod, { spec: { containers: [{ "=(securityContext)": { "=(privileged)": "false" } }] } }).ok,
    ).toBe(false);
    expect(matchPattern(pod, { spec: { "=(hostNetwork)": "false" } }).ok).toBe(true);
    expect(matchPattern(pod, { spec: { "X(hostPID)": "null" } }).ok).toBe(true);
  });
});


describe("Incomplete policy evaluation", () => {
  it("does not report a resource as passed when another matching rule is unsupported", () => {
    const policy = `${template("disallow-latest")}
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: unsupported-rule
spec:
  rules:
    - name: unsupported-context
      match:
        any:
          - resources:
              kinds: [Pod]
      context:
        - name: example
          variable:
            value: example
      validate:
        message: example
        pattern:
          metadata:
            name: "*"
`;
    const result = run(policy);
    expect(outcome(result, "Pod/shop/cart")).toBe("unknown");
    expect(outcome(result, "Pod/shop/catalog")).toBe("blocked");
  });

  it("exposes separate completeness and known outcome for run and resource", () => {
    const policy = `${template("disallow-latest")}
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: unsupported-rule
spec:
  rules:
    - name: unsupported-context
      match:
        any:
          - resources:
              kinds: [Pod]
      context:
        - name: example
          variable:
            value: example
      validate:
        message: example
        pattern:
          metadata:
            name: "*"
`;
    const result = run(policy);
    const cart = result.resources.find((r) => r.id === "Pod/shop/cart");
    expect(cart?.outcome).toBe("unknown");
    expect(cart?.knownOutcome).toBe("passed");
    expect(cart?.unevaluated).toBe(1);
    expect(result.complete).toBe(false);
    expect(result.unevaluatedRules).toBeGreaterThan(0);
  });

  it("keeps a known Enforce violation blocked and counts the unevaluated rules", () => {
    const policy = `${template("disallow-latest")}
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: unsupported-rule
spec:
  rules:
    - name: unsupported-context
      match:
        any:
          - resources:
              kinds: [Pod]
      context:
        - name: example
          variable:
            value: example
      validate:
        message: example
        pattern:
          metadata:
            name: "*"
`;
    const result = run(policy);
    const catalog = result.resources.find((r) => r.id === "Pod/shop/catalog");
    expect(catalog?.outcome).toBe("blocked");
    expect(catalog?.knownOutcome).toBe("blocked");
    expect(catalog?.unevaluated).toBe(1);
  });

  it("keeps unsupported policy documents visible in warnings and marks the run incomplete", () => {
    const policy = `${template("disallow-latest")}
---
apiVersion: example.io/v1
kind: ExoticPolicy
metadata:
  name: not-simulated
spec:
  rules: []
`;
    const result = run(policy);
    expect(result.warnings.some((w) => w.en.includes("ExoticPolicy"))).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("marks a fully simulated run as complete", () => {
    const result = run(template("disallow-latest"));
    expect(result.complete).toBe(true);
    expect(result.unevaluatedRules).toBe(0);
  });
});

describe("Node placement and templates", () => {
  const withNode = `${SAMPLE_RESOURCES}
---
kind: Node
metadata:
  name: worker-1
---
kind: Pod
metadata:
  name: ghost
  namespace: shop
spec:
  nodeName: gpu-9
  containers:
    - image: nginx:1.2
---
kind: Pod
metadata:
  name: landed
  namespace: shop
spec:
  nodeName: worker-1
  containers:
    - image: nginx:1.2
`;
  const runWith = (resources: string): Evaluation => {
    const out = runEngine({ policy: template("disallow-latest"), resources, context: SAMPLE_CONTEXT });
    if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
    return out.evaluation;
  };

  it("marks controller pod templates so they are not shown as scheduled pods", () => {
    const result = runWith(SAMPLE_RESOURCES);
    const deployment = result.resources.find((r) => r.kind === "Deployment");
    expect(deployment?.viaTemplate).toBe(true);
    const pod = result.resources.find((r) => r.kind === "Pod");
    expect(pod?.viaTemplate).toBe(false);
  });

  it("distinguishes a node absent from the input from a scheduled node", () => {
    const result = runWith(withNode);
    const ghost = result.resources.find((r) => r.name === "ghost");
    expect(ghost?.nodeName).toBe("gpu-9");
    expect(ghost?.nodeMissing).toBe(true);
    const landed = result.resources.find((r) => r.name === "landed");
    expect(landed?.nodeMissing).toBe(false);
  });
});

describe("Per-resource rule trace", () => {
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
  const threePolicies = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: policy-a
spec:
  rules:
    - name: add-label
      match:
        any:
          - resources:
              kinds: [Pod]
      mutate:
        patchStrategicMerge:
          metadata:
            labels:
              team: platform
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: policy-b
spec:
  validationFailureAction: Enforce
  rules:
    - name: require-team
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: team label required
        pattern:
          metadata:
            labels:
              team: "?*"
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: policy-c
spec:
  validationFailureAction: Enforce
  rules:
    - name: no-latest
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: latest tag not allowed
        pattern:
          spec:
            containers:
              - image: "!*:latest"
`;

  it("records matching rules in simulation phase order with the final outcome", () => {
    const out = runEngine({ policy: threePolicies, resources: POD, context: SAMPLE_CONTEXT });
    if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
    const resource = out.evaluation.resources[0];
    expect(resource?.results.map((r) => `${r.policy}/${r.rule}`)).toEqual([
      "policy-a/add-label",
      "policy-b/require-team",
      "policy-c/no-latest",
    ]);
    expect(resource?.results.map((r) => r.status)).toEqual(["mutated", "pass", "fail"]);
    expect(resource?.outcome).toBe("blocked");
    expect(resource?.mutated).toBe(true);
  });
});

describe("Before/after mutation preview", () => {
  const MUTATE_LABEL = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: add-team
spec:
  rules:
    - name: add-team
      match:
        any:
          - resources:
              kinds: [Pod, Secret]
      mutate:
        patchStrategicMerge:
          metadata:
            labels:
              team: platform
`;
  const POD = `apiVersion: v1
kind: Pod
metadata:
  name: web
  namespace: shop
spec:
  containers:
    - name: app
      image: nginx:1.2
`;
  const SECRET = `apiVersion: v1
kind: Secret
metadata:
  name: db-creds
  namespace: shop
type: Opaque
data:
  password: c3VwZXItc2VjcmV0LXZhbHVl
`;

  it("exposes redacted before/after YAML only when the object changed", () => {
    const out = runEngine({ policy: MUTATE_LABEL, resources: `${POD}\n---\n${SECRET}`, context: "" });
    if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
    const web = out.evaluation.resources.find((r) => r.name === "web");
    expect(web?.afterYaml).toContain("team: platform");
    expect(web?.beforeYaml).not.toContain("team: platform");
    const secret = out.evaluation.resources.find((r) => r.name === "db-creds");
    expect(secret?.afterYaml).toBeDefined();
    expect(secret?.afterYaml).not.toContain("c3VwZXItc2VjcmV0LXZhbHVl");
    expect(secret?.afterYaml).not.toMatch(/^data:/m);
  });

  it("leaves beforeYaml/afterYaml unset for unchanged resources", () => {
    const out = runEngine({ policy: MUTATE_LABEL, resources: SAMPLE_RESOURCES, context: SAMPLE_CONTEXT });
    if (!out.ok) throw new Error(out.errors.map((e) => e.message.en).join("; "));
    const untouched = out.evaluation.resources.filter((r) => !r.mutated);
    expect(untouched.length).toBeGreaterThan(0);
    for (const r of untouched) expect(r.afterYaml).toBeUndefined();
  });
});
