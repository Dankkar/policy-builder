import { isMap, isSeq, parseAllDocuments } from "yaml";
import type { Source } from "./kyverno/types";

export interface ImportedFile {
  /** Relative path inside the picked folder, or the plain file name. */
  path: string;
  content: string;
}

export interface ReviewItem {
  path: string;
  /** Suggested destination, user-correctable in the review step. */
  role: Source;
  kinds: string[];
  docs: number;
  /** Set when the file is not valid YAML; the file is still listed, never silently dropped. */
  error?: string;
}

const POLICY_KINDS = new Set([
  "ClusterPolicy",
  "Policy",
  "ValidatingPolicy",
  "NamespacedValidatingPolicy",
  "ValidatingAdmissionPolicy",
]);

function docKinds(contents: unknown): string[] {
  if (!isMap(contents)) return [];
  const kind = String(contents.get("kind") ?? "");
  if (kind === "List") {
    const items = contents.get("items", true);
    if (!isSeq(items)) return ["List"];
    const inner = items.items.filter(isMap).map((n) => String(n.get("kind") ?? "")).filter(Boolean);
    return inner.length ? inner : ["List"];
  }
  return kind ? [kind] : [];
}

/** Classify picked files by apiVersion/kind for the import review step. Pure and local: nothing is sent anywhere. */
export function reviewImport(files: ImportedFile[]): ReviewItem[] {
  return files.map((file) => {
    try {
      const docs = parseAllDocuments(file.content);
      const error = docs.find((d) => d.errors.length)?.errors[0];
      if (error) {
        return { path: file.path, role: "resources", kinds: [], docs: 0, error: String(error.message).split("\n")[0] ?? "Invalid YAML" };
      }
      const kinds = [...new Set(docs.flatMap((d) => docKinds(d.contents)))];
      const role: Source = kinds.length > 0 && kinds.every((k) => POLICY_KINDS.has(k)) ? "policy" : "resources";
      return { path: file.path, role, kinds, docs: docs.length };
    } catch (e) {
      return { path: file.path, role: "resources", kinds: [], docs: 0, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/** Append reviewed files to a role buffer, keeping each file's path as a leading comment. */
export function mergeIntoBuffer(current: string, additions: { path: string; content: string }[]): string {
  if (!additions.length) return current;
  const block = additions.map((a) => `# file: ${a.path}\n${a.content.trimEnd()}`).join("\n---\n");
  if (!current.trim()) return `${block}\n`;
  return `${current.trimEnd()}\n---\n${block}\n`;
}
