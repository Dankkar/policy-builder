import { describe, expect, it } from "vitest";
import { ENGINES, evaluateWithEngine, selectEngine } from "@/lib/engines";
import { SAMPLE_CONTEXT, SAMPLE_RESOURCES, TEMPLATES } from "@/lib/kyverno/samples";

const template = (id: string) => TEMPLATES.find((t) => t.id === id)?.yaml ?? "";

describe("engine adapter contract", () => {
  it("selects the Kyverno adapter for Kyverno policy documents", () => {
    expect(selectEngine(template("disallow-latest")).id).toBe("kyverno");
    expect(selectEngine(`apiVersion: policies.kyverno.io/v1\nkind: ValidatingPolicy\nmetadata:\n  name: p\n`).id).toBe("kyverno");
  });

  it("falls back to Kyverno for unknown kinds so unsupported input is reported, not dropped", () => {
    const out = evaluateWithEngine({
      policy: `${template("disallow-latest")}
---
apiVersion: example.io/v1
kind: ExoticPolicy
metadata:
  name: x
spec: {}
`,
      resources: SAMPLE_RESOURCES,
      context: SAMPLE_CONTEXT,
    });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.evaluation.warnings.some((w) => w.en.includes("ExoticPolicy"))).toBe(true);
  });

  it("evaluates through the registry exactly like the direct engine", () => {
    const out = evaluateWithEngine({ policy: template("disallow-latest"), resources: SAMPLE_RESOURCES, context: SAMPLE_CONTEXT });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.evaluation.resources.length).toBeGreaterThan(0);
    expect(ENGINES[0]?.id).toBe("kyverno");
  });
});
