import { describe, expect, it } from "vitest";
import { layoutCluster } from "@/lib/kyverno/layout";
import type { ResourceResult } from "@/lib/kyverno/types";

const pod = (name: string, nodeName = ""): ResourceResult => ({ id: `Pod/default/${name}`, kind: "Pod", name, namespace: "default", nodeName, images: [], outcome: "passed", knownOutcome: "passed", unevaluated: 0, viaTemplate: false, nodeMissing: false, mutated: false, generated: [], results: [] });

describe("cluster grouping", () => {
  it("groups by provided node and separates unscheduled pods", () => {
    const layout = layoutCluster([pod("a", "node-a"), pod("b"), pod("c", "node-a")], "node");
    expect(layout.platforms.find((p) => p.name === "node-a")?.slots).toHaveLength(2);
    expect(layout.platforms.find((p) => p.name === "__unscheduled__")?.slots).toHaveLength(1);
  });
  it("defaults to namespace grouping", () => {
    expect(layoutCluster([pod("a", "node-a")]).platforms[0].name).toBe("default");
  });
});

it("keeps every resource in a deterministic large cluster layout", async () => {
  const { makeCluster } = await import("./fixtures/large-cluster");
  const resources = makeCluster(1000);
  const first = layoutCluster(resources, "node");
  expect(first.platforms.flatMap((p) => p.slots)).toHaveLength(1000);
  expect(layoutCluster(resources, "node")).toEqual(first);
});
