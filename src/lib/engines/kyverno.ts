import { parseAllDocuments, isMap } from "yaml";
import { runEngine } from "../kyverno/engine";
import type { EngineInput } from "../kyverno/types";
import type { EngineAdapter } from "./types";

const l = (vi: string, en: string) => ({ vi, en });

const KINDS = new Set(["ClusterPolicy", "Policy", "ValidatingPolicy", "NamespacedValidatingPolicy", "ValidatingAdmissionPolicy"]);

function claimedKinds(policyYaml: string): string[] {
  const kinds: string[] = [];
  try {
    for (const doc of parseAllDocuments(policyYaml)) {
      if (doc.errors.length || !isMap(doc.contents)) continue;
      const kind = String(doc.contents.get("kind") ?? "");
      if (kind) kinds.push(kind);
    }
  } catch {
    // Invalid YAML is reported by evaluate(); supports() stays conservative.
  }
  return kinds;
}

export const kyvernoAdapter: EngineAdapter = {
  id: "kyverno",
  label: l("Kyverno (mô phỏng)", "Kyverno (simulated)"),
  supports(policyYaml: string) {
    const kinds = claimedKinds(policyYaml);
    return kinds.length > 0 && kinds.every((k) => KINDS.has(k));
  },
  evaluate(input: EngineInput) {
    return runEngine(input);
  },
};
