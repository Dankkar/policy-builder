import { describe, expect, it } from "vitest";
import { checkInputSize, MAX_INPUT_CHARS, RunCoordinator } from "@/lib/run-coordinator";
import type { EngineInput } from "@/lib/kyverno/types";

const small: EngineInput = { policy: "a", resources: "b", context: "c" };

describe("input size guard", () => {
  it("accepts normal input", () => {
    expect(checkInputSize(small)).toBeNull();
  });
  it("rejects oversized input with an actionable bilingual message", () => {
    const big: EngineInput = { policy: "x".repeat(MAX_INPUT_CHARS), resources: "y", context: "" };
    const err = checkInputSize(big);
    expect(err).not.toBeNull();
    expect(err?.en).toContain("too large");
    expect(err?.vi).toContain("quá lớn");
  });
});

describe("run coordinator", () => {
  it("only the latest started run is current", () => {
    const c = new RunCoordinator();
    const first = c.begin();
    const second = c.begin();
    expect(c.isCurrent(first)).toBe(false);
    expect(c.isCurrent(second)).toBe(true);
  });
});
