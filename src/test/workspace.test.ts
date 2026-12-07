import { describe, expect, it } from "vitest";
import {
  addWorkspaceFile,
  applyImportReview,
  compileWorkspace,
  createDefaultWorkspace,
  deleteWorkspaceFile,
  findFileForResource,
  findFileForRule,
  insertExamplePolicy,
  isFileDirty,
  isWorkspaceDirty,
  mapLineToFile,
  nextUntitledPath,
  policySourceMap,
  renameWorkspaceFile,
  setWorkspaceFileRole,
  toggleWorkspaceFile,
  updateWorkspaceFileContent,
  type WorkspaceEntry,
} from "@/lib/workspace";

const INITIAL = {
  policy: "apiVersion: kyverno.io/v1\nkind: ClusterPolicy\nmetadata:\n  name: default-pol\nspec:\n  rules: []\n",
  resources: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: default-pod\n  namespace: shop\n",
  context: "signedImages: []\n",
};

const POL_A = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: pol-a
spec:
  rules:
    - name: rule-a
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: a
        pattern:
          metadata:
            name: "*"
`;

const POL_B = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: pol-b
spec:
  rules:
    - name: rule-b
      match:
        any:
          - resources:
              kinds: [Pod]
      validate:
        message: b
        pattern:
          metadata:
            name: "*"
`;

const POL_C = `apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: pol-c
spec:
  validationActions: [Deny]
  validations:
    - message: c
      expression: "true"
`;

describe("multi-file workspace", () => {
  it("preserves single-file quick-paste text identically and compiles multi-file buffers with exact line spans", () => {
    const defaults = createDefaultWorkspace(INITIAL);
    const single = compileWorkspace(defaults);
    expect(single.input).toEqual(INITIAL);
    expect(single.spans.policy).toEqual([{ path: "policy.yaml", startLine: 1, endLine: 7 }]);

    const multi: WorkspaceEntry[] = [
      { path: "policies/a.yaml", role: "policy", content: "line1\nline2\n", enabled: true },
      { path: "policies/disabled.yaml", role: "policy", content: "ignored\n", enabled: false },
      { path: "policies/b.yaml", role: "policy", content: "b1\nb2\nb3\n", enabled: true },
      { path: "policies/c.yaml", role: "policy", content: "c1\n", enabled: true },
    ];
    const compiled = compileWorkspace(multi);
    expect(compiled.input.policy).toBe("line1\nline2\n---\nb1\nb2\nb3\n---\nc1\n");
    expect(compiled.spans.policy).toEqual([
      { path: "policies/a.yaml", startLine: 1, endLine: 2 },
      { path: "policies/b.yaml", startLine: 4, endLine: 6 },
      { path: "policies/c.yaml", startLine: 8, endLine: 8 },
    ]);

    expect(mapLineToFile(compiled.spans.policy, 2)).toEqual({ path: "policies/a.yaml", line: 2 });
    expect(mapLineToFile(compiled.spans.policy, 5)).toEqual({ path: "policies/b.yaml", line: 2 });
    expect(mapLineToFile(compiled.spans.policy, 8)).toEqual({ path: "policies/c.yaml", line: 1 });
    // Separator line 3 clamps cleanly to preceding file
    expect(mapLineToFile(compiled.spans.policy, 3)).toEqual({ path: "policies/a.yaml", line: 3 });
  });

  it("keeps imported files separate and only replaces untouched defaults for imported roles", () => {
    const defaults = createDefaultWorkspace(INITIAL);
    // User edited context.yaml before importing policies + resources
    const edited = updateWorkspaceFileContent(defaults, "context.yaml", "signedImages:\n  - ghcr.io/acme/app:v1\n");

    const next = applyImportReview(
      edited,
      [
        { path: "policies/a.yaml", role: "policy", content: POL_A },
        { path: "policies/b.yaml", role: "policy", content: POL_B },
        { path: "apps/web.yaml", role: "resources", content: "kind: Pod\nmetadata:\n  name: web\n  namespace: shop\n" },
      ],
      { replaceUntouchedDefaults: true, defaults },
    );

    // Default policy.yaml and resources.yaml were untouched so they were replaced; edited context.yaml was preserved!
    expect(next.map((e) => e.path)).toEqual(["context.yaml", "policies/a.yaml", "policies/b.yaml", "apps/web.yaml"]);
    expect(next.find((e) => e.path === "context.yaml")?.content).toContain("ghcr.io/acme/app:v1");

    // Importing again with an existing path updates it without creating duplicates
    const again = applyImportReview(next, [{ path: "policies/a.yaml", role: "policy", content: POL_C }], {
      replaceUntouchedDefaults: true,
      defaults,
    });
    expect(again.filter((e) => e.path === "policies/a.yaml")).toHaveLength(1);
    expect(again.find((e) => e.path === "policies/a.yaml")?.content).toBe(POL_C);
  });

  it("supports file CRUD, toggle, role change, rename validation and dirty tracking", () => {
    const saved = createDefaultWorkspace(INITIAL);
    const addedPath = nextUntitledPath(saved, "policy");
    expect(addedPath).toBe("policies/policy-2.yaml");

    let drafts = addWorkspaceFile(saved, { path: addedPath, role: "policy", content: POL_A, enabled: true });
    expect(isWorkspaceDirty(drafts, saved)).toBe(true);
    expect(isFileDirty(addedPath, drafts, saved)).toBe(true);
    expect(isFileDirty("policy.yaml", drafts, saved)).toBe(false);

    drafts = toggleWorkspaceFile(drafts, addedPath);
    expect(drafts.find((e) => e.path === addedPath)?.enabled).toBe(false);

    drafts = setWorkspaceFileRole(drafts, addedPath, "resources");
    expect(drafts.find((e) => e.path === addedPath)?.role).toBe("resources");

    expect(renameWorkspaceFile(drafts, addedPath, "")).toEqual({ ok: false, reason: "empty" });
    expect(renameWorkspaceFile(drafts, addedPath, "policy.yaml")).toEqual({ ok: false, reason: "duplicate" });
    const renamed = renameWorkspaceFile(drafts, addedPath, "apps/custom.yaml");
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      drafts = renamed.entries;
      expect(drafts.some((e) => e.path === "apps/custom.yaml")).toBe(true);
    }

    drafts = deleteWorkspaceFile(drafts, "apps/custom.yaml");
    expect(isWorkspaceDirty(drafts, saved)).toBe(false);
  });

  it("locates rules, resources and policy source files across separate files", () => {
    const entries: WorkspaceEntry[] = [
      { path: "policies/a.yaml", role: "policy", content: POL_A, enabled: true },
      { path: "policies/b.yaml", role: "policy", content: POL_B, enabled: true },
      { path: "policies/c.yaml", role: "policy", content: POL_C, enabled: true },
      { path: "apps/shop.yaml", role: "resources", content: INITIAL.resources, enabled: true },
    ];

    expect(findFileForRule(entries, { policy: "pol-b", rule: "rule-b" })).toBe("policies/b.yaml");
    expect(findFileForRule(entries, { policy: "pol-c", rule: "pol-c" })).toBe("policies/c.yaml");
    expect(findFileForResource(entries, { kind: "Pod", name: "default-pod", namespace: "shop" })).toBe("apps/shop.yaml");

    const map = policySourceMap(entries);
    expect(map.get("ClusterPolicy/pol-a")).toBe("policies/a.yaml");
    expect(map.get("ClusterPolicy/pol-b")).toBe("policies/b.yaml");
    expect(map.get("ValidatingPolicy/pol-c")).toBe("policies/c.yaml");
  });

  it("inserts built-in example policies without overwriting or deleting existing workspace files", () => {
    const initial: WorkspaceEntry[] = [
      { path: "policies/a.yaml", role: "policy", content: POL_A, enabled: true },
      { path: "policies/b.yaml", role: "policy", content: POL_B, enabled: false },
      { path: "apps/shop.yaml", role: "resources", content: INITIAL.resources, enabled: true },
      { path: "context.yaml", role: "context", content: INITIAL.context, enabled: true },
    ];

    const first = insertExamplePolicy(initial, { id: "verify-images", yaml: POL_C });
    expect(first.added).toBe(true);
    expect(first.path).toBe("examples/verify-images.yaml");
    expect(first.entries).toHaveLength(5);
    expect(first.entries.map((e) => e.path)).toEqual([
      "policies/a.yaml",
      "policies/b.yaml",
      "apps/shop.yaml",
      "context.yaml",
      "examples/verify-images.yaml",
    ]);
    expect(first.entries.find((e) => e.path === "policies/b.yaml")?.enabled).toBe(false);

    // Focuses and re-enables an existing matching policy without duplicating it.
    const disabledMatch = first.entries.map((e) =>
      e.path === "examples/verify-images.yaml" ? { ...e, enabled: false } : e,
    );
    const second = insertExamplePolicy(disabledMatch, { id: "verify-images", yaml: `  ${POL_C}\n` });
    expect(second.added).toBe(false);
    expect(second.path).toBe("examples/verify-images.yaml");
    expect(second.entries).toHaveLength(5);
    expect(second.entries.find((e) => e.path === "examples/verify-images.yaml")?.enabled).toBe(true);

    // If user edited examples/verify-images.yaml, inserts next free suffix without overwriting edits.
    const modified = first.entries.map((e) =>
      e.path === "examples/verify-images.yaml" ? { ...e, content: "# custom user edit\n" + e.content } : e,
    );
    const third = insertExamplePolicy(modified, { id: "verify-images", yaml: POL_C });
    expect(third.added).toBe(true);
    expect(third.path).toBe("examples/verify-images-2.yaml");
    expect(third.entries).toHaveLength(6);
    expect(third.entries.find((e) => e.path === "examples/verify-images.yaml")?.content).toContain("# custom user edit");
  });
});
