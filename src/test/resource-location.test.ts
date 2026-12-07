import { describe, expect, it } from "vitest";
import { findResourceOffset } from "@/lib/kyverno/resource-location";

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
