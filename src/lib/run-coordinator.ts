import type { EngineInput, L } from "./kyverno/types";

/** Inputs beyond this size are rejected with an actionable message instead of blocking the tab. */
export const MAX_INPUT_CHARS = 1_000_000;

const l = (vi: string, en: string): L => ({ vi, en });

export function checkInputSize(input: EngineInput): L | null {
  const total = input.policy.length + input.resources.length + input.context.length;
  if (total <= MAX_INPUT_CHARS) return null;
  return l(
    `Input quá lớn (${total.toLocaleString("vi-VN")} ký tự, giới hạn ${MAX_INPUT_CHARS.toLocaleString("vi-VN")}). Hãy giảm bớt file đã nhập hoặc chia nhỏ để mô phỏng.`,
    `Input too large (${total.toLocaleString("en-US")} chars, limit ${MAX_INPUT_CHARS.toLocaleString("en-US")}). Reduce the imported files or split them to run the simulation.`,
  );
}

/** Guarantees that only the most recently started run may publish results. */
export class RunCoordinator {
  private latest = 0;
  begin(): number {
    return ++this.latest;
  }
  isCurrent(id: number): boolean {
    return id === this.latest;
  }
}
