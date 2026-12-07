import { describe, expect, it } from "vitest";
import { mergeIntoBuffer, reviewImport, type ImportedFile } from "@/lib/import";

const files: ImportedFile[] = [
  { path: "policies/pss.yaml", content: 'apiVersion: kyverno.io/v1\nkind: ClusterPolicy\nmetadata:\n  name: pss\nspec:\n  rules: []\n' },
  { path: "apps/web.yaml", content: 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\nspec:\n  containers:\n    - image: nginx:1.2\n' },
  {
    path: "apps/list.yaml",
    content: 'apiVersion: v1\nkind: List\nitems:\n  - kind: ConfigMap\n    metadata:\n      name: a\n  - kind: Secret\n    metadata:\n      name: b\n',
  },
  { path: "broken/bad.yaml", content: "kind: [" },
  { path: "notes/readme.txt", content: "not yaml at all: [" },
];

describe("import review", () => {
  it("classifies policy files, resource files and Lists by kind, keeping paths", () => {
    const items = reviewImport(files);
    expect(items.find((i) => i.path === "policies/pss.yaml")?.role).toBe("policy");
    expect(items.find((i) => i.path === "apps/web.yaml")?.role).toBe("resources");
    const list = items.find((i) => i.path === "apps/list.yaml");
    expect(list?.role).toBe("resources");
    expect(list?.kinds).toEqual(["ConfigMap", "Secret"]);
    expect(list?.docs).toBe(1);
  });

  it("lists invalid YAML with its path and an error instead of dropping it", () => {
    const items = reviewImport(files);
    const bad = items.find((i) => i.path === "broken/bad.yaml");
    expect(bad?.error).toBeTruthy();
    expect(bad?.path).toBe("broken/bad.yaml");
  });

  it("merges reviewed files into a buffer with --- separators and path comments", () => {
    const out = mergeIntoBuffer("kind: Namespace\nmetadata:\n  name: shop\n", [
      { path: "apps/web.yaml", content: "kind: Pod\nmetadata:\n  name: web\n" },
      { path: "broken/bad.yaml", content: "kind: [" },
    ]);
    expect(out).toContain("# file: apps/web.yaml");
    expect(out).toContain("# file: broken/bad.yaml");
    expect(out).toContain("---");
    expect(out.startsWith("kind: Namespace")).toBe(true);
    expect(mergeIntoBuffer("", [{ path: "a.yaml", content: "kind: Pod\n" }])).toBe("# file: a.yaml\nkind: Pod\n");
    expect(mergeIntoBuffer("x", [])).toBe("x");
  });
});
