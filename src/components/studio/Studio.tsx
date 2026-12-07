import { ClientOnly } from "@tanstack/react-router";
import { Play, PanelLeft, PanelLeftClose, PanelLeftOpen, Database, Server, Globe, BarChart3, Boxes, RotateCcw, FolderOpen, Download, Upload, ChevronDown, FileCode2, FilePlus2 } from "lucide-react";
import { workloadIcon } from "@/lib/kyverno/workload-icon";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { makeT, type DictKey } from "@/lib/i18n";
import { evaluateWithEngine } from "@/lib/engines";
import { filterPolicyDocs, listPolicies } from "@/lib/kyverno/engine";
import { reviewImport, type ImportedFile, type ReviewItem } from "@/lib/import";
import {
  addWorkspaceFile,
  applyImportReview,
  compileWorkspace,
  createDefaultWorkspace,
  DEFAULT_PATHS,
  deleteWorkspaceFile,
  findFileForResource,
  findFileForRule,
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
import { parseWorkspace, serializeWorkspace } from "@/lib/workspace-file";
import { checkInputSize, RunCoordinator } from "@/lib/run-coordinator";
import { SAMPLE_CONTEXT, SAMPLE_RESOURCES, TEMPLATES } from "@/lib/kyverno/samples";
import type {
  EngineError,
  EngineInput,
  Evaluation,
  Lang,
  Mode,
  Outcome,
  ResourceResult,
  Source,
} from "@/lib/kyverno/types";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, OUTCOME_META, OUTCOMES, Panel, SceneBoundary, Segmented, STATUS_META, TYPE_LABEL, webglSupported } from "./parts";
import { WorkspaceFiles } from "./WorkspaceFiles";

const ClusterScene = lazy(() => import("@/components/scene/ClusterScene"));
const YamlEditor = lazy(() => import("./YamlEditor"));

const INITIAL: EngineInput = {
  policy: TEMPLATES[0]?.yaml ?? "",
  resources: SAMPLE_RESOURCES,
  context: SAMPLE_CONTEXT,
};
const DEFAULT_FILES: WorkspaceEntry[] = createDefaultWorkspace(INITIAL);

interface MappedError extends EngineError {
  filePath?: string;
  localLine?: number;
}

const SOURCES: Source[] = ["policy", "resources", "context"];
const BAR: Record<Outcome, string> = {
  blocked: "bg-block",
  audited: "bg-audit",
  warned: "bg-warn",
  unknown: "bg-unknown",
  passed: "bg-allow",
  unmatched: "bg-idle",
};

function safeRun(input: EngineInput) {
  try {
    return evaluateWithEngine(input);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    return { ok: false as const, errors: [{ source: "policy" as const, message: { vi: text, en: text } }] };
  }
}

const mostSevere = (resources: ResourceResult[]): string | null => {
  for (const o of OUTCOMES) {
    const hit = resources.find((r) => r.outcome === o);
    if (hit) return hit.id;
  }
  return null;
};

interface Props {
  lang: Lang;
  mode: Mode;
  onLang: (lang: Lang) => void;
  onMode: (mode: Mode) => void;
}

export function Studio({ lang, mode, onLang, onMode }: Props) {
  const t = useMemo(() => makeT(lang), [lang]);
  const learn = mode === "learn";
  const [files, setFiles] = useState<WorkspaceEntry[]>(() => createDefaultWorkspace(INITIAL));
  const [appliedFiles, setAppliedFiles] = useState<WorkspaceEntry[]>(() => createDefaultWorkspace(INITIAL));
  const [activePaths, setActivePaths] = useState<Record<Source, string>>({ ...DEFAULT_PATHS });
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(() => {
    const out = safeRun(INITIAL);
    return out.ok ? out.evaluation : null;
  });
  const [errors, setErrors] = useState<MappedError[]>([]);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Source>("policy");
  const [selectedId, setSelectedId] = useState<string | null>(() => mostSevere(evaluation?.resources ?? []));
  const [reveal, setReveal] = useState<{ resource: Pick<ResourceResult, "kind" | "name" | "namespace">; request: number } | null>(null);
  const [revealRule, setRevealRule] = useState<{ policy: string; rule: string; request: number } | null>(null);
  const [revealLine, setRevealLine] = useState<{ line: number; request: number } | null>(null);
  const [editorOpen, setEditorOpen] = useState(true);
  const [editorWidth, setEditorWidth] = useState(46);
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<"namespace" | "node">("namespace");
  const [group, setGroup] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const [focusRequest, setFocusRequest] = useState(0);
  const [fitRequest, setFitRequest] = useState(0);
  const [listLimit, setListLimit] = useState(100);
  const [template, setTemplate] = useState(TEMPLATES[0]?.id ?? "");
  const [disabledPolicies, setDisabledPolicies] = useState<ReadonlySet<string>>(new Set());
  const [review, setReview] = useState<ReviewItem[] | null>(null);
  const [reviewChecked, setReviewChecked] = useState<ReadonlySet<string>>(new Set());
  const [replaceDefaults, setReplaceDefaults] = useState(true);
  const yamlFileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const importContents = useRef(new Map<string, string>());
  const wsInput = useRef<HTMLInputElement>(null);
  const latestFiles = useRef(files);
  latestFiles.current = files;

  const onFilesPicked = async (list: FileList | null) => {
    if (!list?.length) return;
    const picked: ImportedFile[] = await Promise.all(
      Array.from(list)
        .filter((f) => /\.ya?ml$/i.test(f.name))
        .map(async (f) => ({
          path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          content: await f.text(),
        })),
    );
    if (!picked.length) return;
    importContents.current = new Map(picked.map((p) => [p.path, p.content]));
    const items = reviewImport(picked);
    setReview(items);
    setReviewChecked(new Set(items.map((i) => i.path)));
    setReplaceDefaults(true);
  };

  const confirmReview = (runNow: boolean) => {
    if (!review) return;
    const additions: { path: string; role: Source; content: string }[] = [];
    for (const item of review) {
      if (!reviewChecked.has(item.path)) continue;
      const content = importContents.current.get(item.path);
      if (content == null) continue;
      additions.push({ path: item.path, role: item.role, content });
    }
    if (!additions.length) {
      setReview(null);
      return;
    }
    const nextFiles = applyImportReview(latestFiles.current, additions, {
      replaceUntouchedDefaults: replaceDefaults,
      defaults: DEFAULT_FILES,
    });
    const firstByRole = new Map<Source, string>();
    for (const item of additions) {
      if (!firstByRole.has(item.role)) firstByRole.set(item.role, item.path);
    }
    setFiles(nextFiles);
    setActivePaths((prev) => {
      const updated = { ...prev };
      for (const [role, path] of firstByRole) updated[role] = path;
      return updated;
    });
    const firstAddition = additions[0];
    if (firstAddition) setTab(firstAddition.role);
    setExplorerOpen(true);
    setReview(null);
    if (runNow) applyFiles(nextFiles, disabledPolicies);
  };

  const exportWorkspace = () => {
    const compiled = compileWorkspace(latestFiles.current);
    const blob = new Blob([serializeWorkspace(compiled.input, [...disabledPolicies], latestFiles.current)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "policy-builder-workspace.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const onWorkspacePicked = async (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    const out = parseWorkspace(await f.text());
    if (!out.ok) {
      setErrors([{ source: "policy", message: out.error }]);
      return;
    }
    const nextDisabled = new Set(out.data.disabledPolicies);
    const nextFiles = out.data.files?.length ? out.data.files : createDefaultWorkspace(out.data.drafts);
    const firstPath = (role: Source) => nextFiles.find((entry) => entry.role === role)?.path ?? DEFAULT_PATHS[role];
    setFiles(nextFiles);
    setActivePaths({
      policy: firstPath("policy"),
      resources: firstPath("resources"),
      context: firstPath("context"),
    });
    const hasMulti = SOURCES.some((role) => nextFiles.filter((entry) => entry.role === role).length > 1);
    setExplorerOpen(hasMulti);
    if (applyFiles(nextFiles, nextDisabled)) setDisabledPolicies(nextDisabled);
  };

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const runs = useRef(new RunCoordinator());
  const applyFiles = (nextFiles: WorkspaceEntry[], disabled: ReadonlySet<string>): boolean => {
    const runId = runs.current.begin();
    const compiled = compileWorkspace(nextFiles);
    const tooBig = checkInputSize(compiled.input);
    if (tooBig) {
      setErrors([{ source: "policy", message: tooBig }]);
      return false;
    }
    const out = safeRun({ ...compiled.input, policy: filterPolicyDocs(compiled.input.policy, disabled) });
    if (!runs.current.isCurrent(runId)) return false;
    if (!out.ok) {
      const mapped: MappedError[] = out.errors.map((e) => {
        const hit = mapLineToFile(compiled.spans[e.source], e.line);
        if (!hit) return e;
        return {
          ...e,
          filePath: hit.path,
          ...(hit.line !== undefined ? { localLine: hit.line } : {}),
        };
      });
      setErrors(mapped);
      return false;
    }
    setErrors([]);
    setAppliedFiles(nextFiles);
    setEvaluation(out.evaluation);
    setRevision((r) => r + 1);
    setSelectedId((prev) =>
      out.evaluation.resources.some((r) => r.id === prev) ? prev : mostSevere(out.evaluation.resources),
    );
    return true;
  };
  const apply = (nextFiles: WorkspaceEntry[]) => applyFiles(nextFiles, disabledPolicies);
  const togglePolicy = (key: string) => {
    const next = new Set(disabledPolicies);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (applyFiles(latestFiles.current, next)) setDisabledPolicies(next);
  };

  const resetWorkspace = () => {
    if (dirty && !window.confirm(t("resetConfirm"))) return;
    const next = createDefaultWorkspace(INITIAL);
    const empty = new Set<string>();
    setFiles(next);
    setActivePaths({ ...DEFAULT_PATHS });
    setDisabledPolicies(empty);
    setExplorerOpen(true);
    setReview(null);
    setTemplate(TEMPLATES[0]?.id ?? "");
    setTab("policy");
    applyFiles(next, empty);
  };

  const addFileInTab = () => {
    const path = nextUntitledPath(latestFiles.current, tab);
    const next = addWorkspaceFile(latestFiles.current, { path, role: tab, content: "", enabled: true });
    setFiles(next);
    setActivePaths((prev) => ({ ...prev, [tab]: path }));
    setExplorerOpen(true);
  };

  const jumpToResource = (resource: Pick<ResourceResult, "kind" | "name" | "namespace">) => {
    const targetPath = findFileForResource(latestFiles.current, resource);
    setTab("resources");
    if (targetPath) setActivePaths((prev) => ({ ...prev, resources: targetPath }));
    setEditorOpen(true);
    setRevealRule(null);
    setRevealLine(null);
    setReveal((previous) => ({ resource, request: (previous?.request ?? 0) + 1 }));
  };

  const jumpToRule = (policy: string, rule: string) => {
    const targetPath = findFileForRule(latestFiles.current, { policy, rule });
    setTab("policy");
    if (targetPath) setActivePaths((prev) => ({ ...prev, policy: targetPath }));
    setEditorOpen(true);
    setReveal(null);
    setRevealLine(null);
    setRevealRule((previous) => ({ policy, rule, request: (previous?.request ?? 0) + 1 }));
  };

  const selectResource = (id: string) => {
    setSelectedId(id);
    const resource = evaluation?.resources.find((item) => item.id === id);
    if (resource) {
      setFocusRequest((v) => v + 1);
      jumpToResource(resource);
    }
  };

  const dirty = useMemo(() => isWorkspaceDirty(files, appliedFiles), [files, appliedFiles]);
  const roleFiles = useMemo(() => files.filter((f) => f.role === tab), [files, tab]);
  const activeFile = roleFiles.find((f) => f.path === activePaths[tab]) ?? roleFiles[0] ?? null;
  const errorPaths = useMemo(
    () => new Set(errors.map((e) => e.filePath).filter((p): p is string => Boolean(p))),
    [errors],
  );
  const hasWebgl = useMemo(() => (typeof document !== "undefined" ? webglSupported() : false), []);
  const appliedCompiled = useMemo(() => compileWorkspace(appliedFiles), [appliedFiles]);
  const allPolicies = useMemo(() => listPolicies(appliedCompiled.input.policy), [appliedCompiled.input.policy]);
  const policyFilesCount = useMemo(() => files.filter((f) => f.role === "policy").length, [files]);
  const sourceByPolicy = useMemo(() => policySourceMap(appliedFiles), [appliedFiles]);
  const resources = evaluation?.resources ?? [];
  const score = evaluation?.score;
  const selected = resources.find((r) => r.id === selectedId) ?? null;
  const groupOf = (r: ResourceResult) => groupBy === "node"
    ? (r.kind === "Pod" ? r.nodeName || "__unscheduled__" : "__nonpod__")
    : (r.kind === "Namespace" ? r.name : r.namespace || "__cluster__");
  const groupLabel = (name: string) => name === "__unscheduled__" ? (lang === "vi" ? "Chưa có node" : "No node")
    : name === "__nonpod__" ? (lang === "vi" ? "Tài nguyên khác" : "Other resources")
    : name === "__cluster__" ? (lang === "vi" ? "Cấp cluster" : "Cluster-scoped") : name;
  const groups = useMemo(() => [...new Set(resources.map(groupOf))].sort(), [resources, groupBy]);
  const kinds = useMemo(() => [...new Set(resources.map((r) => r.kind))].sort(), [resources]);
  const filtered = useMemo(() => resources.filter((r) => {
    const matchesText = `${r.kind} ${r.name} ${r.namespace} ${r.nodeName ?? ""} ${r.images.join(" ")}`.toLowerCase().includes(query.toLowerCase());
    const matchesOutcome = outcomeFilter === "all" || (outcomeFilter === "flagged"
      ? ["blocked", "audited", "warned", "unknown"].includes(r.outcome) : r.outcome === outcomeFilter);
    return matchesText && matchesOutcome && (kindFilter === "all" || r.kind === kindFilter) && (!group || groupOf(r) === group);
  }), [resources, query, outcomeFilter, kindFilter, group, groupBy]);
  const sorted = useMemo(() => [...filtered].sort((a, b) => OUTCOMES.indexOf(a.outcome) - OUTCOMES.indexOf(b.outcome)), [filtered]);
  const outcomeLabels = useMemo(
    () => Object.fromEntries(OUTCOMES.map((o) => [o, t(OUTCOME_META[o].label)])) as Record<Outcome, string>,
    [t],
  );
  const scoreTone =
    score?.value == null ? "text-muted-foreground" : score.value >= 90 ? "text-allow" : score.value >= 60 ? "text-audit-ink" : "text-block";

  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-[1700px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <div className="mr-auto min-w-0">
            <h1 className="font-display text-lg font-semibold tracking-tight">Kyverno Policy Studio</h1>
            <p className="text-xs text-muted-foreground">{t("tagline")}</p>
          </div>
          <Segmented<Mode>
            label={t("modeAria")}
            value={mode}
            onChange={onMode}
            options={[
              { value: "learn", label: t("modeLearn") },
              { value: "expert", label: t("modeExpert") },
            ]}
          />
          <Segmented<Lang>
            label={t("langAria")}
            value={lang}
            onChange={onLang}
            options={[
              { value: "vi", label: "Tiếng Việt" },
              { value: "en", label: "English" },
            ]}
          />
        </div>
      </header>

      <main style={{ "--editor-width": editorOpen ? `${editorWidth}%` : "3.5rem" } as React.CSSProperties} className="mx-auto grid max-w-[1900px] gap-4 px-4 py-4 motion-safe:transition-[grid-template-columns] motion-safe:duration-300 motion-safe:ease-out lg:grid-cols-[var(--editor-width)_minmax(0,1fr)]">
        {/* ---------- editor ---------- */}
        <div className="min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start">
          <div className="flex items-center gap-2 rounded-lg border bg-card p-2">
            <Button variant="ghost" size="sm" onClick={() => setEditorOpen((open) => !open)} aria-expanded={editorOpen} aria-controls="editor-content" aria-label={editorOpen ? (lang === "vi" ? "Thu gọn editor" : "Collapse editor") : (lang === "vi" ? "Mở editor" : "Open editor")}>
              {editorOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
            </Button>
            {editorOpen && <label className="hidden min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground lg:flex">
              <span className="whitespace-nowrap">{lang === "vi" ? "Độ rộng" : "Width"}</span>
              <input aria-label={lang === "vi" ? "Độ rộng editor" : "Editor width"} type="range" min="25" max="60" value={editorWidth} onChange={(e) => setEditorWidth(Number(e.target.value))} className="w-full" />
              <button type="button" className="shrink-0 underline" onClick={() => setEditorWidth(46)}>Reset</button>
            </label>}
            <div className={cn("shrink-0", !editorOpen && "ml-auto")}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="h-8 gap-1.5" data-testid="workspace-menu">
                    <FolderOpen className="size-3.5" />
                    {t("wsMenu")}
                    <ChevronDown className="size-3 opacity-70" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onSelect={() => yamlFileInput.current?.click()}>
                    <FileCode2 className="mr-2 size-4" />
                    {t("importYamlFiles")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => folderInput.current?.click()}>
                    <FolderOpen className="mr-2 size-4" />
                    {t("importFolder")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => wsInput.current?.click()}>
                    <Upload className="mr-2 size-4" />
                    {t("openWs")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={exportWorkspace}>
                    <Download className="mr-2 size-4" />
                    {t("saveWs")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={resetWorkspace}>
                    <RotateCcw className="mr-2 size-4" />
                    {t("resetWs")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <input
              ref={yamlFileInput}
              type="file"
              multiple
              accept=".yaml,.yml"
              className="hidden"
              onChange={(e) => {
                void onFilesPicked(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={folderInput}
              type="file"
              multiple
              className="hidden"
              {...({ webkitdirectory: "" } as Record<string, string>)}
              onChange={(e) => {
                void onFilesPicked(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={wsInput}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void onWorkspacePicked(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
          <div id="editor-content" className={editorOpen ? "space-y-3" : "hidden"}>
          {learn && (
            <div className="rounded-lg border border-primary/25 bg-accent p-3">
              <p className="font-display text-sm font-semibold text-accent-foreground">{t("howTitle")}</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm text-accent-foreground">
                <li>{t("how1")}</li>
                <li>{t("how2")}</li>
                <li>{t("how3")}</li>
              </ol>
            </div>
          )}
          <section className="overflow-hidden rounded-lg border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-xs"
                data-testid="toggle-file-rail"
                aria-expanded={explorerOpen}
                aria-label={t("toggleFileRail")}
                onClick={() => setExplorerOpen((open) => !open)}
              >
                <PanelLeft className="size-3.5" />
                <span>{t("filesLabel")}</span>
                <span className="text-[11px] tabular-nums text-muted-foreground">({files.length})</span>
              </Button>
              {!explorerOpen && (
                <Segmented<Source>
                  label={t("editorAria")}
                  value={tab}
                  onChange={setTab}
                  options={SOURCES.map((s) => ({ value: s, label: t(`tab_${s}`) }))}
                />
              )}
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
                <Select
                  value={template}
                  onValueChange={(id) => {
                    const tpl = TEMPLATES.find((x) => x.id === id);
                    if (!tpl) return;
                    setTemplate(id);
                    setTab("policy");
                    const nonPolicy = latestFiles.current.filter((entry) => entry.role !== "policy");
                    const nextFiles: WorkspaceEntry[] = [
                      { path: DEFAULT_PATHS.policy, role: "policy", content: tpl.yaml, enabled: true },
                      ...nonPolicy,
                    ];
                    const empty = new Set<string>();
                    setFiles(nextFiles);
                    setActivePaths((prev) => ({ ...prev, policy: DEFAULT_PATHS.policy }));
                    setDisabledPolicies(empty);
                    applyFiles(nextFiles, empty);
                  }}
                >
                  <SelectTrigger aria-label={t("examples")} className="h-8 w-[190px] max-w-full text-xs">
                    <SelectValue placeholder={t("examples")} />
                  </SelectTrigger>
                  <SelectContent>
                    {TEMPLATES.map((tpl) => (
                      <SelectItem key={tpl.id} value={tpl.id}>
                        {tpl.title[lang]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" className="h-8" onClick={() => apply(latestFiles.current)}>
                  <Play />
                  {t("save")}
                </Button>
              </div>
            </div>
            {review && (
              <div className="border-b bg-accent p-3" data-testid="import-review">
                <p className="font-display text-sm font-semibold text-accent-foreground">{t("reviewTitle")}</p>
                <ul className="mt-1 max-h-48 space-y-1 overflow-auto">
                  {review.map((item) => (
                    <li key={item.path} className="flex flex-wrap items-center gap-2 text-xs">
                      <label className="inline-flex min-w-0 items-center gap-1">
                        <input
                          type="checkbox"
                          checked={reviewChecked.has(item.path)}
                          aria-label={item.path}
                          onChange={() =>
                            setReviewChecked((prev) => {
                              const n = new Set(prev);
                              if (n.has(item.path)) n.delete(item.path);
                              else n.add(item.path);
                              return n;
                            })
                          }
                        />
                        <span className="truncate font-mono">{item.path}</span>
                      </label>
                      <select
                        aria-label={`${item.path} role`}
                        value={item.role}
                        className="h-7 rounded-md border bg-background px-1"
                        onChange={(e) =>
                          setReview((items) => items?.map((x) => (x.path === item.path ? { ...x, role: e.target.value as Source } : x)) ?? null)
                        }
                      >
                        {SOURCES.map((s) => (
                          <option key={s} value={s}>
                            {t(`tab_${s}`)}
                          </option>
                        ))}
                      </select>
                      <span className={item.error ? "font-medium text-block" : "text-muted-foreground"}>
                        {item.error ? item.error : `${item.docs} doc · ${item.kinds.join(", ") || "?"}`}
                      </span>
                    </li>
                  ))}
                </ul>
                <label className="mt-2 inline-flex items-center gap-1.5 text-xs text-accent-foreground">
                  <input
                    type="checkbox"
                    checked={replaceDefaults}
                    onChange={(e) => setReplaceDefaults(e.target.checked)}
                  />
                  {t("replaceDefaults")}
                </label>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" className="h-8" onClick={() => confirmReview(true)}>
                    {t("importAddRun")}
                  </Button>
                  <Button size="sm" variant="outline" className="h-8" onClick={() => confirmReview(false)}>
                    {t("importAddDraft")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-8" onClick={() => setReview(null)}>
                    {t("importCancel")}
                  </Button>
                </div>
              </div>
            )}
            <div
              className={cn(
                "grid grid-cols-1",
                explorerOpen ? "md:grid-cols-[208px_minmax(0,1fr)]" : "md:grid-cols-1",
                learn ? "lg:h-[calc(100vh-19.5rem)]" : "lg:h-[calc(100vh-12rem)]",
                "lg:min-h-[400px]",
              )}
            >
              {explorerOpen && (
                <WorkspaceFiles
                  role={tab}
                  entries={files}
                  appliedEntries={appliedFiles}
                  activePath={activeFile?.path ?? null}
                  errorPaths={errorPaths}
                  lang={lang}
                  t={t}
                  onChangeTab={setTab}
                  onSelect={(path) => setActivePaths((prev) => ({ ...prev, [tab]: path }))}
                  onAdd={addFileInTab}
                  onToggleEnabled={(path) => {
                    const next = toggleWorkspaceFile(latestFiles.current, path);
                    setFiles(next);
                    applyFiles(next, disabledPolicies);
                  }}
                  onRename={(oldPath, newPath) => {
                    const res = renameWorkspaceFile(latestFiles.current, oldPath, newPath);
                    if (!res.ok) return res;
                    setFiles(res.entries);
                    setActivePaths((prev) => (prev[tab] === oldPath ? { ...prev, [tab]: res.path } : prev));
                    return { ok: true, path: res.path };
                  }}
                  onDelete={(path) => {
                    const wasEnabled = latestFiles.current.find((entry) => entry.path === path)?.enabled ?? false;
                    const next = deleteWorkspaceFile(latestFiles.current, path);
                    setFiles(next);
                    if (wasEnabled) applyFiles(next, disabledPolicies);
                  }}
                />
              )}
              <div className="flex min-h-0 min-w-0 flex-col">
                <div className="flex items-center gap-2 border-b bg-muted px-3 py-1.5 text-xs">
                  <p className="min-w-0 flex-1 truncate text-muted-foreground" title={activeFile?.path ?? `${tab}.yaml`}>
                    {learn ? t(`hint_${tab}`) : (activeFile?.path ?? `${tab}.yaml`)}
                  </p>
                  {activeFile && (
                    <select
                      aria-label={t("fileRoleLabel")}
                      value={activeFile.role}
                      onChange={(e) => {
                        const nextRole = e.target.value as Source;
                        const next = setWorkspaceFileRole(latestFiles.current, activeFile.path, nextRole);
                        setFiles(next);
                        setTab(nextRole);
                        setActivePaths((prev) => ({ ...prev, [nextRole]: activeFile.path }));
                        if (activeFile.enabled) applyFiles(next, disabledPolicies);
                      }}
                      className="h-6 shrink-0 rounded border bg-background px-1.5 text-[11px] text-foreground"
                    >
                      {SOURCES.map((s) => (
                        <option key={s} value={s}>
                          {t(`tab_${s}`)}
                        </option>
                      ))}
                    </select>
                  )}
                  <p data-testid="save-state" className={cn("shrink-0 font-medium", dirty ? "text-audit-ink" : "text-allow")}>
                    {dirty ? t("unsaved") : t("applied")}
                  </p>
                </div>
                {tab === "resources" && (
                  <p className="border-b bg-muted px-3 py-1 text-[11px] text-muted-foreground">{t("secretNote")}</p>
                )}
                <div className="h-[400px] min-h-0 flex-1 md:h-[460px] lg:h-auto lg:min-h-[380px]">
                  {activeFile ? (
                    <ClientOnly fallback={null}>
                      <Suspense
                        fallback={<p className="p-3 text-sm text-muted-foreground">{t("loadingEditor")}</p>}
                      >
                        <YamlEditor
                          key={`${tab}:${activeFile.path}`}
                          reveal={tab === "resources" ? reveal : null}
                          revealRule={tab === "policy" ? revealRule : null}
                          revealLine={revealLine}
                          label={t(`tab_${tab}`)}
                          value={activeFile.content}
                          onChange={(value) => setFiles((prev) => updateWorkspaceFileContent(prev, activeFile.path, value))}
                          onSave={() => apply(latestFiles.current)}
                        />
                      </Suspense>
                    </ClientOnly>
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground">
                      <p>{t("noFilesInTab")}</p>
                      <Button size="sm" variant="outline" onClick={addFileInTab}>
                        <FilePlus2 className="size-3.5" />
                        {t("newFile")}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>
            {errors.length > 0 && (
              <div role="alert" className="border-t border-block/40 bg-block/10 px-3 py-2 text-xs">
                <p className="font-medium text-block">{t("errTitle")}</p>
                <ul className="mt-1 space-y-0.5">
                  {errors.map((e, i) => {
                    const lineNum = e.localLine ?? e.line;
                    const text = `${t(`tab_${e.source}`)}${e.filePath ? ` · ${e.filePath}` : ""}${lineNum ? ` (${t("line")} ${lineNum})` : ""}: ${e.message[lang]}`;
                    return (
                      <li key={i} className="font-mono">
                        {e.filePath ? (
                          <button
                            type="button"
                            className="text-left underline decoration-dotted underline-offset-2 hover:text-primary"
                            onClick={() => {
                              setTab(e.source);
                              setActivePaths((prev) => ({ ...prev, [e.source]: e.filePath! }));
                              setEditorOpen(true);
                              setReveal(null);
                              setRevealRule(null);
                              setRevealLine((prev) => ({ line: lineNum ?? 1, request: (prev?.request ?? 0) + 1 }));
                            }}
                          >
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
          </div>
        </div>

        {/* ---------- cluster ---------- */}
        <div className="min-w-0 space-y-4">
          <section className="rounded-lg border bg-card p-3" data-testid="score">
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4">
              <div className="text-center">
                <p className={cn("font-display text-4xl font-semibold leading-none", scoreTone)} data-testid="score-value">
                  {score?.value ?? "–"}
                  <span className="text-base font-medium text-muted-foreground">/100</span>
                </p>
                <p className="mt-1 text-xs font-medium">{t("score")}</p>
              </div>
              <div className="min-w-0">
                <div className="flex h-2.5 overflow-hidden rounded-sm bg-muted" aria-hidden>
                  {score &&
                    OUTCOMES.map((o) => {
                      const n = resources.filter((r) => r.outcome === o).length;
                      return n ? <span key={o} className={BAR[o]} style={{ width: `${(100 * n) / score.total}%` }} /> : null;
                    })}
                </div>
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {OUTCOMES.map((o) => {
                    const n = resources.filter((r) => r.outcome === o).length;
                    return (
                      <li key={o} data-outcome={o} className="flex items-center gap-1.5 text-xs">
                        <span className={cn("size-2.5 rounded-xs", OUTCOME_META[o].dot)} aria-hidden />
                        <span className="font-mono font-medium">{n}</span>
                        <span className="text-muted-foreground">{t(OUTCOME_META[o].label)}</span>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {score?.value == null ? t("scoreNone") : learn ? t("scoreHint") : `${score.inScope}/${score.total} ${t("inScope")}`}
                </p>
                {evaluation && !evaluation.complete && (
                  <p className="mt-1 text-xs font-medium text-audit-ink" data-testid="incomplete-note">
                    {t("incRun")}
                    {evaluation.unevaluatedRules > 0 ? ` (${evaluation.unevaluatedRules} ${t("incRules")})` : ""}
                  </p>
                )}
                {dirty && evaluation && (
                  <p className="mt-1 text-xs font-medium text-audit-ink" data-testid="stale-note">
                    {t("staleRun")}
                  </p>
                )}
              </div>
            </div>
          </section>

          <Panel title={t("cluster")} actions={<Button variant="outline" size="sm" onClick={() => setFitRequest((v) => v + 1)}><RotateCcw /> {lang === "vi" ? "Tổng quan" : "Fit view"}</Button>}>
            <div className="flex flex-wrap items-center gap-2 border-b p-3 text-xs">
              <input className="h-9 min-w-[180px] flex-1 rounded-md border bg-background px-3" value={query} onChange={(e) => { setQuery(e.target.value); setListLimit(100); }} placeholder={lang === "vi" ? "Tìm tên, namespace, node, image..." : "Search name, namespace, node, image..."} aria-label={lang === "vi" ? "Tìm tài nguyên" : "Search resources"} />
              <select aria-label={lang === "vi" ? "Nhóm theo" : "Group by"} className="h-9 rounded-md border bg-background px-2" value={groupBy} onChange={(e) => { setGroupBy(e.target.value as "namespace" | "node"); setGroup(""); }}><option value="namespace">Namespace</option><option value="node">Node</option></select>
              <select aria-label={lang === "vi" ? "Lọc nhóm" : "Filter group"} className="h-9 max-w-[160px] rounded-md border bg-background px-2" value={group} onChange={(e) => { setGroup(e.target.value); setListLimit(100); }}><option value="">{lang === "vi" ? "Tất cả nhóm" : "All groups"}</option>{groups.map((g) => <option key={g || "cluster"} value={g}>{groupLabel(g)}</option>)}</select>
              <select aria-label={lang === "vi" ? "Lọc loại" : "Filter kind"} className="h-9 rounded-md border bg-background px-2" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}><option value="all">{lang === "vi" ? "Mọi loại" : "All kinds"}</option>{kinds.map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select>
              <select aria-label={lang === "vi" ? "Lọc trạng thái" : "Filter outcome"} className="h-9 rounded-md border bg-background px-2" value={outcomeFilter} onChange={(e) => setOutcomeFilter(e.target.value)}><option value="all">{lang === "vi" ? "Mọi trạng thái" : "All outcomes"}</option><option value="flagged">{lang === "vi" ? "Cần chú ý" : "Flagged"}</option>{OUTCOMES.map((o) => <option key={o} value={o}>{t(OUTCOME_META[o].label)}</option>)}</select>
              <span className="text-muted-foreground">{filtered.length}/{resources.length}</span>
              {(query || group || kindFilter !== "all" || outcomeFilter !== "all") && <button className="underline" onClick={() => { setQuery(""); setGroup(""); setKindFilter("all"); setOutcomeFilter("all"); }}>{lang === "vi" ? "Xóa lọc" : "Clear"}</button>}
            </div>
            {filtered.length === 0 && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{lang === "vi" ? "Không có tài nguyên khớp bộ lọc." : "No resources match the current filters."}</p>}
            {filtered.length > 200 && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{lang === "vi" ? "Đang gom nhóm để giữ hiệu năng. Bấm nhóm để xem chi tiết." : "Grouped for performance. Select a group to see details."}</p>}
            <div className="relative h-[320px] bg-scene sm:h-[440px]">
              <ClientOnly fallback={null}>
                {hasWebgl ? (
                  <Suspense
                    fallback={
                      <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
                        {t("loadingScene")}
                      </p>
                    }
                  >
                    <SceneBoundary
                      fallback={
                        <p className="flex h-full items-center justify-center p-3 text-center text-sm text-muted-foreground" data-testid="no-webgl">
                          {t("noWebgl")}
                        </p>
                      }
                    >
                      <ClusterScene
                        resources={filtered}
                        groupBy={groupBy}
                        focusRequest={focusRequest}
                        fitRequest={fitRequest}
                        onGroupSelect={(name) => { setGroup(name); setListLimit(100); }}
                        revision={revision}
                        selectedId={selectedId}
                        onSelect={selectResource}
                        labels={{ outcome: outcomeLabels, clusterScoped: t("clusterScoped") }}
                        fallbackText={t("noWebgl")}
                      />
                    </SceneBoundary>
                  </Suspense>
                ) : (
                  <p className="flex h-full items-center justify-center p-3 text-center text-sm text-muted-foreground" data-testid="no-webgl">
                    {t("noWebgl")}
                  </p>
                )}
              </ClientOnly>
            </div>
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">{lang === "vi" ? "Kéo để xoay · cuộn để zoom · kéo chuột phải để di chuyển · biểu tượng chỉ là suy đoán từ manifest" : "Drag to orbit · scroll to zoom · right-drag to pan · icons are inferred from manifest data"}</p>
            <ul aria-label={t("legend")} className="flex flex-wrap gap-x-4 gap-y-1 border-t px-3 py-2">
              {(
                [
                  { dot: "bg-mutate", key: "lg_mutate" },
                  { dot: "bg-generate", key: "lg_generate" },
                ] satisfies { dot: string; key: DictKey }[]
              ).map((item) => (
                <li key={item.key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className={cn("size-2.5 rounded-xs", item.dot)} aria-hidden />
                  {t(item.key)}
                </li>
              ))}
              <li className="text-xs text-muted-foreground">{t("simNote")}</li>
            </ul>
          </Panel>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={t("details")}>
              <div className="p-3" data-testid="details">
                {!selected && <p className="text-sm text-muted-foreground">{t("pickHint")}</p>}
                {selected && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-mono text-sm font-medium">
                          {selected.namespace ? `${selected.namespace}/` : ""}
                          {selected.name}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          {selected.kind}
                          {selected.images.length ? ` · ${selected.images.join(", ")}` : ""}
                        </p>
                      </div>
                      <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium", OUTCOME_META[selected.outcome].badge)}>
                        {t(OUTCOME_META[selected.outcome].label)}
                      </span>
                    </div>
                    <p className="text-sm">{t(OUTCOME_META[selected.outcome].exp)}</p>
                    {selected.unevaluated > 0 && (
                      <p className="text-xs font-medium text-audit-ink">
                        {selected.unevaluated} {t("incRules")}
                      </p>
                    )}
                    <div className="flex items-center gap-2 text-xs text-muted-foreground"><WorkloadGlyph resource={selected} /><span>{workloadIcon(selected.labels ?? {}, selected.images).evidence}</span></div>
                    {selected.kind === "Pod" && (
                      <p className="text-xs text-muted-foreground">
                        Node:{" "}
                        {selected.nodeName
                          ? selected.nodeMissing
                            ? `${selected.nodeName} (${lang === "vi" ? "không có trong input" : "not in input"})`
                            : selected.nodeName
                          : lang === "vi"
                            ? "Chưa có / không được cung cấp"
                            : "Unscheduled / not provided"}
                      </p>
                    )}
                    {selected.viaTemplate && (
                      <p className="text-xs text-muted-foreground">
                        {lang === "vi" ? "Mẫu pod của controller — không phải pod đang chạy" : "Controller pod template — not a scheduled pod"}
                      </p>
                    )}
                    {!!selected.owners?.length && (
                      <p className="text-xs text-muted-foreground">
                        Owner:{" "}
                        {selected.owners.map((o, i) => (
                          <span key={i}>
                            {i > 0 ? ", " : ""}
                            <button
                              type="button"
                              className="underline underline-offset-2 hover:text-primary"
                              onClick={() => jumpToResource({ kind: o.kind, name: o.name, namespace: selected.namespace })}
                            >
                              {o.kind}/{o.name}
                            </button>
                          </span>
                        ))}
                      </p>
                    )}
                    {selected.results.length === 0 && learn && (
                      <p className="text-xs text-muted-foreground">{t("noResults")}</p>
                    )}
                    <ul className="space-y-2">
                      {selected.results.map((r, i) => (
                        <li key={i} className="rounded-md border p-2">
                          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                            <span className="font-mono text-[10px] text-muted-foreground" aria-hidden>{i + 1}</span>
                            <button
                              type="button"
                              className="truncate text-left font-mono text-xs underline decoration-dotted underline-offset-2 hover:text-primary"
                              onClick={() => jumpToRule(r.policy, r.rule)}
                            >
                              {r.policy}
                              {r.rule !== r.policy ? ` / ${r.rule}` : ""}
                            </button>
                            <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium", STATUS_META[r.status].badge)}>
                              {t(STATUS_META[r.status].label)}
                            </span>
                          </div>
                          <p className={cn("mt-0.5 text-[11px] font-medium", TYPE_LABEL[r.type].text)}>
                            {TYPE_LABEL[r.type].label}
                            {r.type === "validate" || r.type === "verifyImages" ? ` · ${ACTION_LABEL[r.action]}` : ""}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">{r.message[lang]}</p>
                          {r.changes.map((c) => (
                            <p key={c} className="mt-0.5 break-all font-mono text-xs text-mutate">
                              + {c}
                            </p>
                          ))}
                        </li>
                      ))}
                    </ul>
                    {selected.afterYaml && (
                      <div className="rounded-md border p-2" data-testid="mutation-diff">
                        <p className="text-xs font-medium">{t("diffTitle")}</p>
                        {selected.outcome === "blocked" && (
                          <p className="mt-0.5 text-[11px] font-medium text-audit-ink">{t("hypothetical")}</p>
                        )}
                        <div className="mt-1 grid gap-2 sm:grid-cols-2">
                          <div className="min-w-0">
                            <p className="text-[11px] text-muted-foreground">{t("beforeYaml")}</p>
                            <pre className="max-h-40 overflow-auto rounded-sm bg-muted p-1.5 font-mono text-[11px]">{selected.beforeYaml}</pre>
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] text-muted-foreground">{t("afterYaml")}</p>
                            <pre className="max-h-40 overflow-auto rounded-sm bg-muted p-1.5 font-mono text-[11px]">{selected.afterYaml}</pre>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Panel>

            <Panel title={`${t("allResources")} (${filtered.length}/${resources.length})`}>
              <ul className="max-h-[420px] divide-y overflow-auto" data-testid="resource-list">
                {sorted.slice(0, listLimit).map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-pressed={r.id === selectedId}
                      onClick={() => selectResource(r.id)}
                      className={cn(
                        "grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-accent",
                        r.id === selectedId && "bg-accent",
                      )}
                    >
                      <span className={cn("size-2.5 rounded-xs", OUTCOME_META[r.outcome].dot)} aria-hidden />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 truncate font-mono text-xs">
                          <WorkloadGlyph resource={r} />
                          {r.namespace ? `${r.namespace}/` : ""}
                          {r.name}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">{r.kind}{r.kind === "Pod" ? ` · ${r.nodeName || (lang === "vi" ? "Chưa có node" : "No node")}` : ""} · {workloadIcon(r.labels ?? {}, r.images).evidence}</span>
                      </span>
                      <span className={cn("shrink-0 text-[11px] font-medium", OUTCOME_META[r.outcome].text)}>
                        {t(OUTCOME_META[r.outcome].label)}
                        {r.unevaluated > 0 && <span className="ml-1 font-semibold text-audit-ink">+{r.unevaluated}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {sorted.length > listLimit && <button className="w-full border-t p-2 text-xs underline" onClick={() => setListLimit((v) => v + 100)}>{lang === "vi" ? "Xem thêm" : "Show more"} ({listLimit}/{sorted.length})</button>}
            </Panel>
          </div>

          {evaluation && (
            <section className="rounded-lg border bg-card p-3 text-xs">
              <p className="font-display text-sm font-semibold">{t("policies")}</p>
              <ul className="mt-1.5 space-y-1">
                {(allPolicies.length ? allPolicies : evaluation.policies).map((p) => {
                  const key = `${p.kind}/${p.name}`;
                  const off = disabledPolicies.has(key);
                  const srcPath = sourceByPolicy.get(key);
                  return (
                    <li key={key} className="font-mono">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={!off}
                          onChange={() => togglePolicy(key)}
                          aria-label={`${key} ${lang === "vi" ? "bật/tắt trong mô phỏng" : "toggle in simulation"}`}
                        />
                        <span className={off ? "text-muted-foreground line-through" : ""}>{key}</span>
                      </label>
                      <span className="font-sans text-muted-foreground">
                        {" "}
                        · {p.rules} {t("rulesWord")} · {p.types.map((x) => TYPE_LABEL[x].label).join(", ")}
                        {p.actions.length ? ` · ${p.actions.map((a) => ACTION_LABEL[a]).join(", ")}` : ""}
                      </span>
                      {policyFilesCount > 1 && srcPath && (
                        <>
                          {" · "}
                          <button
                            type="button"
                            onClick={() => {
                              setTab("policy");
                              setActivePaths((prev) => ({ ...prev, policy: srcPath }));
                              setEditorOpen(true);
                            }}
                            className="font-mono text-[11px] text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-primary"
                          >
                            {srcPath}
                          </button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
              {evaluation.warnings.length > 0 && (
                <>
                  <p className="mt-2 font-medium text-audit-ink">{t("warnings")}</p>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                    {evaluation.warnings.map((w) => (
                      <li key={w.en}>{w[lang]}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
        </div>
      </main>
      <footer className="border-t bg-card">
        <div className="mx-auto max-w-[1700px] px-4 py-3">
          <a
            className="text-xs text-muted-foreground underline"
            href="https://github.com/newnol/policy-builder/blob/main/docs/local-data.md"
            target="_blank"
            rel="noreferrer"
          >
            {t("privacyLink")}
          </a>
        </div>
      </footer>
    </div>
  );
}

function WorkloadGlyph({ resource }: { resource: ResourceResult }) {
  const identity = workloadIcon(resource.labels ?? {}, resource.images);
  const icons = { postgresql: Database, redis: Server, nginx: Globe, grafana: BarChart3, generic: Boxes };
  const Icon = icons[identity.icon];
  return <Icon className="size-4 shrink-0" aria-label={identity.icon} />;
}
