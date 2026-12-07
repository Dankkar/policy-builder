import type { EngineInput, EngineOutput } from "../kyverno/types";
import { kyvernoAdapter } from "./kyverno";
import type { EngineAdapter } from "./types";

/** Registered adapters in priority order. Kyverno is first and remains the fallback. */
export const ENGINES: EngineAdapter[] = [kyvernoAdapter];

/** Picks the first adapter that claims the policy YAML; falls back to Kyverno so unsupported input is reported, not dropped. */
export function selectEngine(policyYaml: string): EngineAdapter {
  return ENGINES.find((e) => e.supports(policyYaml)) ?? kyvernoAdapter;
}

export function evaluateWithEngine(input: EngineInput): EngineOutput {
  return selectEngine(input.policy).evaluate(input);
}
