import { describe, expect, it } from "vitest";
import { findResourceOffset, findRuleOffset } from "@/lib/kyverno/resource-location";

const yaml = `kind: Pod
metadata:
  name: same
  namespace: one
---
kind: Pod
metadata:
  name: same
  namespace: two
---
kind: List
items:
  - kind: Pod
    metadata:
      name: nested
`;

describe("resource location", () => {
  it("finds the matching namespace in a multi-document draft", () => {
    const pos = findResourceOffset(yaml, { kind: "Pod", name: "same", namespace: "two" });
    expect(pos).not.toBeNull();
    expect(yaml.slice(pos!)).toContain("kind: Pod\nmetadata:\n  name: same\n  namespace: two");
  });
  it("locates items inside a Kubernetes List and defaults their namespace", () => {
    const pos = findResourceOffset(yaml, { kind: "Pod", name: "nested", namespace: "default" });
    expect(pos).not.toBeNull();
    expect(yaml.slice(pos!)).toContain("kind: Pod\n    metadata:");
  });
  it("does not navigate to a different resource or crash on an invalid draft", () => {
    expect(findResourceOffset(yaml, { kind: "Pod", name: "missing", namespace: "default" })).toBeNull();
    expect(findResourceOffset("kind: [", { kind: "Pod", name: "same", namespace: "one" })).toBeNull();
  });
});

const policies = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: policy-a
spec:
  rules:
    - name: shared-rule
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: from policy-a
        pattern:
          metadata:
            name: "*"
---
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: policy-b
spec:
  rules:
    - name: shared-rule
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: from policy-b
        pattern:
          metadata:
            name: "*"
`;

describe("rule location", () => {
  it("opens the matching rule even when two policies reuse the rule name", () => {
    const posA = findRuleOffset(policies, { policy: "policy-a", rule: "shared-rule" });
    expect(posA).not.toBeNull();
    expect(policies.slice(posA!)).toContain("from policy-a");
    const posB = findRuleOffset(policies, { policy: "policy-b", rule: "shared-rule" });
    expect(posB).not.toBeNull();
    expect(policies.slice(posB!)).toContain("from policy-b");
    expect(posA).not.toBe(posB);
  });
  it("returns null for an unknown rule, unknown policy or invalid draft", () => {
    expect(findRuleOffset(policies, { policy: "policy-a", rule: "missing" })).toBeNull();
    expect(findRuleOffset(policies, { policy: "nope", rule: "shared-rule" })).toBeNull();
    expect(findRuleOffset("kind: [", { policy: "policy-a", rule: "shared-rule" })).toBeNull();
  });
});
