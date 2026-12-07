import type { EngineInput, EngineOutput, L } from "../kyverno/types";

/**
 * Contract for a policy-engine adapter. Adapters are pure: they parse and
 * evaluate the YAML text locally and never touch the network. Unsupported
 * input must surface as `error` rule results or run warnings, never as a
 * silent pass.
 */
export interface EngineAdapter {
  id: string;
  label: L;
  /** True when this adapter claims the given policy YAML (by apiVersion/kind). */
  supports(policyYaml: string): boolean;
  evaluate(input: EngineInput): EngineOutput;
}
