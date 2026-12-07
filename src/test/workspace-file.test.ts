import { describe, expect, it } from "vitest";
import { parseWorkspace, serializeWorkspace, WORKSPACE_KIND, WORKSPACE_VERSION } from "@/lib/workspace-file";
import type { EngineInput } from "@/lib/kyverno/types";

const drafts: EngineInput = { policy: "kind: ClusterPolicy\n", resources: "kind: Pod\n", context: "" };

describe("workspace file", () => {
  it("round-trips drafts and disabled policies", () => {
    const text = serializeWorkspace(drafts, ["ClusterPolicy/extra"]);
    const out = parseWorkspace(text);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.data.version).toBe(WORKSPACE_VERSION);
      expect(out.data.kind).toBe(WORKSPACE_KIND);
      expect(out.data.drafts).toEqual(drafts);
      expect(out.data.disabledPolicies).toEqual(["ClusterPolicy/extra"]);
    }
  });

  it("rejects malformed JSON without applying anything", () => {
    const out = parseWorkspace("{not json");
    expect(out.ok).toBe(false);
  });

  it("rejects wrong kind and unsupported versions", () => {
    expect(parseWorkspace(JSON.stringify({ kind: "other", version: WORKSPACE_VERSION, drafts })).ok).toBe(false);
    expect(parseWorkspace(JSON.stringify({ kind: WORKSPACE_KIND, version: 99, drafts })).ok).toBe(false);
  });

  it("round-trips multi-file entries when present and validates files schema", () => {
    const files = [
      { path: "policies/a.yaml", role: "policy" as const, content: "kind: ClusterPolicy\n", enabled: true },
      { path: "apps/pod.yaml", role: "resources" as const, content: "kind: Pod\n", enabled: false },
    ];
    const text = serializeWorkspace(drafts, ["ClusterPolicy/extra"], files);
    const out = parseWorkspace(text);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.data.files).toEqual(files);
    }

    expect(parseWorkspace(JSON.stringify({ kind: WORKSPACE_KIND, version: WORKSPACE_VERSION, drafts, files: "bad" })).ok).toBe(false);
    expect(
      parseWorkspace(
        JSON.stringify({
          kind: WORKSPACE_KIND,
          version: WORKSPACE_VERSION,
          drafts,
          files: [
            { path: "a.yaml", role: "policy", content: "", enabled: true },
            { path: "a.yaml", role: "policy", content: "", enabled: false },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it("rejects missing or mistyped draft fields", () => {
    expect(parseWorkspace(JSON.stringify({ kind: WORKSPACE_KIND, version: WORKSPACE_VERSION, drafts: { policy: 1, resources: "", context: "" } })).ok).toBe(false);
    expect(parseWorkspace(JSON.stringify({ kind: WORKSPACE_KIND, version: WORKSPACE_VERSION })).ok).toBe(false);
  });
});
