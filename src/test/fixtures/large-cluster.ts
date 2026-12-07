import type { ResourceResult } from "@/lib/kyverno/types";

/** Deterministic synthetic resources; no real cluster data. */
export function makeCluster(count: number): ResourceResult[] {
  return Array.from({ length: count }, (_, i) => {
    const namespace = `namespace-${i % 12}`;
    const name = `pod-${i}`;
    const outcome: ResourceResult["outcome"] = i % 11 === 0 ? "blocked" : i % 7 === 0 ? "unknown" : "passed";
    return {
      id: `Pod/${namespace}/${name}`, kind: "Pod", namespace, name,
      nodeName: i % 7 === 0 ? "" : `node-${i % 24}`,
      labels: {}, images: [i % 4 === 0 ? "redis:7" : "example/app:1"],
      outcome, knownOutcome: outcome, unevaluated: outcome === "unknown" ? 1 : 0,
      viaTemplate: false, nodeMissing: false,
      mutated: false, generated: [], results: [],
    };
  });
}
