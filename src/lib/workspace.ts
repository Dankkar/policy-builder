import { listPolicies } from "./kyverno/engine";
import { findResourceOffset, findRuleOffset, type RuleIdentity } from "./kyverno/resource-location";
import type { EngineInput, ResourceResult, Source } from "./kyverno/types";

export interface WorkspaceEntry {
  path: string;
  role: Source;
  content: string;
  enabled: boolean;
}

export interface SourceSpan {
  path: string;
  startLine: number;
  endLine: number;
}

export const DEFAULT_PATHS: Record<Source, string> = {
  policy: "policy.yaml",
  resources: "resources.yaml",
  context: "context.yaml",
};

const ROLE_PREFIX: Record<Source, string> = {
  policy: "policies/policy",
  resources: "resources/resource",
  context: "context/context",
};

export function createDefaultWorkspace(initial: EngineInput): WorkspaceEntry[] {
  return [
    { path: DEFAULT_PATHS.policy, role: "policy", content: initial.policy, enabled: true },
    { path: DEFAULT_PATHS.resources, role: "resources", content: initial.resources, enabled: true },
    { path: DEFAULT_PATHS.context, role: "context", content: initial.context, enabled: true },
  ];
}

/** Combine enabled entries of one role into a single engine input buffer while recording 1-based line spans per file. */
export function compileRole(entries: readonly WorkspaceEntry[], role: Source): { text: string; spans: SourceSpan[] } {
  const active = entries.filter((e) => e.role === role && e.enabled);
  if (active.length === 0) return { text: "", spans: [] };
  if (active.length === 1) {
    const only = active[0];
    if (!only) return { text: "", spans: [] };
    return {
      text: only.content,
      spans: [{ path: only.path, startLine: 1, endLine: only.content.split("\n").length }],
    };
  }
  const chunks: string[] = [];
  const spans: SourceSpan[] = [];
  let cursor = 1;
  for (const entry of active) {
    const chunk = entry.content.replace(/\n+$/, "");
    const lines = chunk.split("\n").length;
    spans.push({ path: entry.path, startLine: cursor, endLine: cursor + lines - 1 });
    chunks.push(chunk);
    cursor += lines + 1;
  }
  return { text: `${chunks.join("\n---\n")}\n`, spans };
}

export function compileWorkspace(entries: readonly WorkspaceEntry[]): {
  input: EngineInput;
  spans: Record<Source, SourceSpan[]>;
} {
  const policy = compileRole(entries, "policy");
  const resources = compileRole(entries, "resources");
  const context = compileRole(entries, "context");
  return {
    input: { policy: policy.text, resources: resources.text, context: context.text },
    spans: { policy: policy.spans, resources: resources.spans, context: context.spans },
  };
}

/** Map a 1-based line number from a compiled role buffer back to its source entry and local 1-based line. */
export function mapLineToFile(
  spans: readonly SourceSpan[],
  line?: number,
): { path: string; line?: number } | null {
  const first = spans[0];
  if (!first) return null;
  if (line === undefined) return { path: first.path };
  for (const span of spans) {
    if (line >= span.startLine && line <= span.endLine) {
      return { path: span.path, line: line - span.startLine + 1 };
    }
  }
  let target = first;
  for (const span of spans) {
    if (span.startLine <= line) target = span;
  }
  return { path: target.path, line: Math.max(1, line - target.startLine + 1) };
}

/**
 * Add reviewed imports as separate workspace entries without concatenating files into one buffer.
 * Untouched default sample files are optionally replaced only for the roles being imported.
 */
export function applyImportReview(
  current: readonly WorkspaceEntry[],
  additions: readonly { path: string; role: Source; content: string }[],
  options?: { replaceUntouchedDefaults?: boolean; defaults?: readonly WorkspaceEntry[] },
): WorkspaceEntry[] {
  if (!additions.length) return [...current];
  const importedRoles = new Set(additions.map((a) => a.role));
  const defaultByPath = new Map((options?.defaults ?? []).map((d) => [d.path, d.content]));

  const next: WorkspaceEntry[] = current
    .filter((entry) => {
      if (!options?.replaceUntouchedDefaults) return true;
      if (!importedRoles.has(entry.role)) return true;
      if (entry.path !== DEFAULT_PATHS[entry.role]) return true;
      return entry.content !== defaultByPath.get(entry.path);
    })
    .map((entry) => ({ ...entry }));

  for (const item of additions) {
    const idx = next.findIndex((e) => e.path === item.path);
    const updated: WorkspaceEntry = {
      path: item.path,
      role: item.role,
      content: item.content,
      enabled: true,
    };
    if (idx >= 0) next[idx] = updated;
    else next.push(updated);
  }
  return next;
}

export function nextUntitledPath(entries: readonly WorkspaceEntry[], role: Source): string {
  const existing = new Set(entries.map((e) => e.path));
  let index = 2;
  while (existing.has(`${ROLE_PREFIX[role]}-${index}.yaml`)) {
    index += 1;
  }
  return `${ROLE_PREFIX[role]}-${index}.yaml`;
}

export function addWorkspaceFile(entries: readonly WorkspaceEntry[], entry: WorkspaceEntry): WorkspaceEntry[] {
  const idx = entries.findIndex((e) => e.path === entry.path);
  if (idx >= 0) return entries.map((e, i) => (i === idx ? { ...entry } : e));
  return [...entries, { ...entry }];
}

export function insertExamplePolicy(
  entries: readonly WorkspaceEntry[],
  template: { id: string; yaml: string },
): { entries: WorkspaceEntry[]; path: string; added: boolean } {
  const exactMatch = entries.find(
    (entry) => entry.role === "policy" && entry.content.trim() === template.yaml.trim(),
  );
  if (exactMatch) {
    const next = exactMatch.enabled
      ? [...entries]
      : entries.map((entry) => (entry.path === exactMatch.path ? { ...entry, enabled: true } : entry));
    return { entries: next, path: exactMatch.path, added: false };
  }

  const used = new Set(entries.map((entry) => entry.path));
  let path = `examples/${template.id}.yaml`;
  let n = 2;
  while (used.has(path)) {
    path = `examples/${template.id}-${n}.yaml`;
    n += 1;
  }

  const next = addWorkspaceFile(entries, {
    path,
    role: "policy",
    content: template.yaml,
    enabled: true,
  });
  return { entries: next, path, added: true };
}

export function updateWorkspaceFileContent(
  entries: readonly WorkspaceEntry[],
  path: string,
  content: string,
): WorkspaceEntry[] {
  return entries.map((e) => (e.path === path ? { ...e, content } : e));
}

export function toggleWorkspaceFile(entries: readonly WorkspaceEntry[], path: string): WorkspaceEntry[] {
  return entries.map((e) => (e.path === path ? { ...e, enabled: !e.enabled } : e));
}

export function setWorkspaceFileRole(
  entries: readonly WorkspaceEntry[],
  path: string,
  role: Source,
): WorkspaceEntry[] {
  return entries.map((e) => (e.path === path ? { ...e, role } : e));
}

export function renameWorkspaceFile(
  entries: readonly WorkspaceEntry[],
  oldPath: string,
  rawNewPath: string,
): { ok: true; entries: WorkspaceEntry[]; path: string } | { ok: false; reason: "empty" | "duplicate" } {
  const nextPath = rawNewPath.trim();
  if (!nextPath) return { ok: false, reason: "empty" };
  if (nextPath === oldPath) return { ok: true, entries: [...entries], path: nextPath };
  if (entries.some((e) => e.path === nextPath)) return { ok: false, reason: "duplicate" };
  return {
    ok: true,
    entries: entries.map((e) => (e.path === oldPath ? { ...e, path: nextPath } : e)),
    path: nextPath,
  };
}

export function deleteWorkspaceFile(entries: readonly WorkspaceEntry[], path: string): WorkspaceEntry[] {
  return entries.filter((e) => e.path !== path);
}

export function isFileDirty(
  path: string,
  drafts: readonly WorkspaceEntry[],
  applied: readonly WorkspaceEntry[],
): boolean {
  const draft = drafts.find((e) => e.path === path);
  const saved = applied.find((e) => e.path === path);
  if (!draft && !saved) return false;
  if (!draft || !saved) return true;
  return draft.content !== saved.content || draft.role !== saved.role || draft.enabled !== saved.enabled;
}

export function isWorkspaceDirty(
  drafts: readonly WorkspaceEntry[],
  applied: readonly WorkspaceEntry[],
): boolean {
  if (drafts.length !== applied.length) return true;
  for (let i = 0; i < drafts.length; i += 1) {
    const a = drafts[i];
    const b = applied[i];
    if (!a || !b) return true;
    if (a.path !== b.path || a.role !== b.role || a.content !== b.content || a.enabled !== b.enabled) {
      return true;
    }
  }
  return false;
}

export function findFileForRule(entries: readonly WorkspaceEntry[], rule: RuleIdentity): string | null {
  for (const entry of entries) {
    if (entry.role !== "policy") continue;
    if (findRuleOffset(entry.content, rule) !== null) return entry.path;
  }
  if (rule.rule === rule.policy) {
    for (const entry of entries) {
      if (entry.role !== "policy") continue;
      if (listPolicies(entry.content).some((p) => p.name === rule.policy)) return entry.path;
    }
  }
  return null;
}

export function findFileForResource(
  entries: readonly WorkspaceEntry[],
  resource: Pick<ResourceResult, "kind" | "name" | "namespace">,
): string | null {
  for (const entry of entries) {
    if (entry.role !== "resources") continue;
    if (findResourceOffset(entry.content, resource) !== null) return entry.path;
  }
  return null;
}

export function policySourceMap(entries: readonly WorkspaceEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (entry.role !== "policy") continue;
    for (const info of listPolicies(entry.content)) {
      const key = `${info.kind}/${info.name}`;
      if (!map.has(key)) map.set(key, entry.path);
    }
  }
  return map;
}
