import { Environment } from "@marcbachmann/cel-js";

let env: Environment | null = null;

/** Evaluates a CEL expression the way an admission policy would; throws on parse or runtime errors. */
export function celEval(expression: string, context: Record<string, unknown>): unknown {
  env ??= new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
  });
  return env.evaluate(expression, context);
}

export const celError = (e: unknown): string => (e instanceof Error ? (e.message.split("\n")[0] ?? e.message) : String(e));
