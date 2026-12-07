import type { EngineInput, L } from "./kyverno/types";

export const WORKSPACE_VERSION = 1;
export const WORKSPACE_KIND = "policy-builder-workspace";

export interface WorkspaceFile {
  version: typeof WORKSPACE_VERSION;
  kind: typeof WORKSPACE_KIND;
  exportedAt: string;
  drafts: EngineInput;
  disabledPolicies: string[];
}

export type ParseResult = { ok: true; data: WorkspaceFile } | { ok: false; error: L };

const l = (vi: string, en: string): L => ({ vi, en });

export function serializeWorkspace(drafts: EngineInput, disabledPolicies: readonly string[]): string {
  const file: WorkspaceFile = {
    version: WORKSPACE_VERSION,
    kind: WORKSPACE_KIND,
    exportedAt: new Date().toISOString(),
    drafts: { policy: drafts.policy, resources: drafts.resources, context: drafts.context },
    disabledPolicies: [...disabledPolicies],
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Parse and validate a workspace file. Malformed or unsupported input is reported, never applied. */
export function parseWorkspace(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: l("File không phải JSON hợp lệ.", "The file is not valid JSON.") };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: l("File không đúng định dạng workspace.", "The file is not a workspace document.") };
  }
  const f = raw as Record<string, unknown>;
  if (f["kind"] !== WORKSPACE_KIND) {
    return { ok: false, error: l("File không phải của Policy Builder (kind khác).", "The file is not a Policy Builder workspace (unexpected kind).") };
  }
  if (f["version"] !== WORKSPACE_VERSION) {
    return { ok: false, error: l(`Phiên bản workspace ${String(f["version"])} chưa được hỗ trợ (chỉ hỗ trợ v${WORKSPACE_VERSION}).`, `Workspace version ${String(f["version"])} is not supported (only v${WORKSPACE_VERSION}).`) };
  }
  const drafts = f["drafts"];
  if (typeof drafts !== "object" || drafts === null) {
    return { ok: false, error: l("Workspace thiếu trường drafts.", "The workspace is missing the drafts field.") };
  }
  const d = drafts as Record<string, unknown>;
  for (const key of ["policy", "resources", "context"] as const) {
    if (typeof d[key] !== "string") {
      return { ok: false, error: l(`Workspace thiếu drafts.${key}.`, `The workspace is missing drafts.${key}.`) };
    }
  }
  const disabled = f["disabledPolicies"];
  if (disabled !== undefined && (!Array.isArray(disabled) || disabled.some((x) => typeof x !== "string"))) {
    return { ok: false, error: l("Trường disabledPolicies không hợp lệ.", "The disabledPolicies field is invalid.") };
  }
  return {
    ok: true,
    data: {
      version: WORKSPACE_VERSION,
      kind: WORKSPACE_KIND,
      exportedAt: typeof f["exportedAt"] === "string" ? f["exportedAt"] : "",
      drafts: { policy: d["policy"], resources: d["resources"], context: d["context"] } as EngineInput,
      disabledPolicies: Array.isArray(disabled) ? disabled : [],
    },
  };
}
