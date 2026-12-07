import { describe, expect, it } from "vitest";
import { workloadIcon } from "@/lib/kyverno/workload-icon";

describe("workload identity", () => {
  it("recognizes exact image names, ignoring tag, digest and registry", () => {
    expect(workloadIcon({}, ["registry.example:5000/library/postgres:16@sha256:abc"]).icon).toBe("postgresql");
    expect(workloadIcon({}, ["evil-notredis:latest"]).icon).toBe("generic");
  });
  it("does not guess when evidence conflicts or a sidecar is unknown", () => {
    expect(workloadIcon({ "app.kubernetes.io/name": "redis" }, ["postgres:16"]).icon).toBe("generic");
    expect(workloadIcon({}, ["redis:7", "my-sidecar:1"]).icon).toBe("generic");
  });
  it("accepts recognized labels and generic unknowns", () => {
    expect(workloadIcon({ "app.kubernetes.io/name": "grafana" }, []).icon).toBe("grafana");
    expect(workloadIcon({}, []).icon).toBe("generic");
  });
});
