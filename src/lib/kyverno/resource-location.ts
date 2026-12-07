import { isMap, isSeq, parseAllDocuments } from "yaml";
import type { ResourceResult } from "./types";

type ResourceIdentity = Pick<ResourceResult, "kind" | "name" | "namespace">;

/** Locate a resource in the editor's current draft without changing or reserializing YAML. */
export function findResourceOffset(text: string, resource: ResourceIdentity): number | null {
  try {
    for (const doc of parseAllDocuments(text)) {
      if (doc.errors.length || !isMap(doc.contents)) continue;
      const root = doc.contents;
      const items = root.get("items", true);
      const nodes = root.get("kind") === "List" && isSeq(items) ? items.items : [root];
      for (const node of nodes) {
        if (!isMap(node)) continue;
        const metadata = node.get("metadata", true);
        if (!isMap(metadata)) continue;
        const namespace = resource.namespace === "" ? "" : String(metadata.get("namespace") ?? "default");
        if (
          node.get("kind") === resource.kind &&
          metadata.get("name") === resource.name &&
          namespace === resource.namespace
        ) {
          return node.range?.[0] ?? null;
        }
      }
    }
  } catch {
    // Drafts may be temporarily invalid while the user edits them.
  }
  return null;
}
