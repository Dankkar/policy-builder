import { ClientOnly } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { makeT, type DictKey } from "@/lib/i18n";
import { runEngine } from "@/lib/kyverno/engine";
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
import { ACTION_LABEL, OUTCOME_META, OUTCOMES, Panel, Segmented, STATUS_META, TYPE_LABEL } from "./parts";

const ClusterScene = lazy(() => import("@/components/scene/ClusterScene"));
const YamlEditor = lazy(() => import("./YamlEditor"));

const INITIAL: EngineInput = {
  policy: TEMPLATES[0]?.yaml ?? "",
  resources: SAMPLE_RESOURCES,
  context: SAMPLE_CONTEXT,
};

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
    return runEngine(input);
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
  const [drafts, setDrafts] = useState<EngineInput>(INITIAL);
  const [applied, setApplied] = useState<EngineInput>(INITIAL);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(() => {
    const out = safeRun(INITIAL);
    return out.ok ? out.evaluation : null;
  });
  const [errors, setErrors] = useState<EngineError[]>([]);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Source>("policy");
  const [selectedId, setSelectedId] = useState<string | null>(() => mostSevere(evaluation?.resources ?? []));
  const [reveal, setReveal] = useState<{ resource: ResourceResult; request: number } | null>(null);
  const [template, setTemplate] = useState(TEMPLATES[0]?.id ?? "");
  const latest = useRef(drafts);
  latest.current = drafts;

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const apply = (next: EngineInput) => {
    const out = safeRun(next);
    if (!out.ok) {
      setErrors(out.errors);
      return;
    }
    setErrors([]);
    setApplied(next);
    setEvaluation(out.evaluation);
    setRevision((r) => r + 1);
    setSelectedId((prev) =>
      out.evaluation.resources.some((r) => r.id === prev) ? prev : mostSevere(out.evaluation.resources),
    );
  };

  const selectResource = (id: string) => {
    setSelectedId(id);
    const resource = evaluation?.resources.find((item) => item.id === id);
    if (resource) {
      setTab("resources");
      setReveal((previous) => ({ resource, request: (previous?.request ?? 0) + 1 }));
    }
  };

  const dirty = SOURCES.some((s) => drafts[s] !== applied[s]);
  const resources = evaluation?.resources ?? [];
  const score = evaluation?.score;
  const selected = resources.find((r) => r.id === selectedId) ?? null;
  const sorted = useMemo(
    () => [...resources].sort((a, b) => OUTCOMES.indexOf(a.outcome) - OUTCOMES.indexOf(b.outcome)),
    [resources],
  );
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

      <main className="mx-auto grid max-w-[1700px] gap-4 px-4 py-4 lg:grid-cols-2">
        {/* ---------- editor ---------- */}
        <div className="min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start">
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
              <Segmented<Source>
                label={t("editorAria")}
                value={tab}
                onChange={setTab}
                options={SOURCES.map((s) => ({ value: s, label: t(`tab_${s}`) }))}
              />
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
                <Select
                  value={template}
                  onValueChange={(id) => {
                    const tpl = TEMPLATES.find((x) => x.id === id);
                    if (!tpl) return;
                    setTemplate(id);
                    setTab("policy");
                    const next = { ...latest.current, policy: tpl.yaml };
                    setDrafts(next);
                    apply(next);
                  }}
                >
                  <SelectTrigger aria-label={t("examples")} className="h-8 w-[220px] max-w-full text-xs">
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
                <Button size="sm" className="h-8" onClick={() => apply(latest.current)}>
                  <Play />
                  {t("save")}
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b bg-muted px-3 py-1.5 text-xs">
              <p className="truncate text-muted-foreground">{learn ? t(`hint_${tab}`) : `${tab}.yaml`}</p>
              <p data-testid="save-state" className={cn("shrink-0 font-medium", dirty ? "text-audit-ink" : "text-allow")}>
                {dirty ? t("unsaved") : t("applied")}
              </p>
            </div>
            <div className={cn("h-[460px]", learn ? "lg:h-[calc(100vh-19.5rem)]" : "lg:h-[calc(100vh-12rem)]", "lg:min-h-[380px]")}>
              <ClientOnly fallback={null}>
                <Suspense
                  fallback={<p className="p-3 text-sm text-muted-foreground">{t("loadingEditor")}</p>}
                >
                  <YamlEditor
                    key={tab}
                    reveal={tab === "resources" ? reveal : null}
                    label={t(`tab_${tab}`)}
                    value={drafts[tab]}
                    onChange={(value) => setDrafts((d) => ({ ...d, [tab]: value }))}
                    onSave={() => apply(latest.current)}
                  />
                </Suspense>
              </ClientOnly>
            </div>
            {errors.length > 0 && (
              <div role="alert" className="border-t border-block/40 bg-block/10 px-3 py-2 text-xs">
                <p className="font-medium text-block">{t("errTitle")}</p>
                <ul className="mt-1 space-y-0.5">
                  {errors.map((e, i) => (
                    <li key={i} className="font-mono">
                      {t(`tab_${e.source}`)}
                      {e.line ? ` (${t("line")} ${e.line})` : ""}: {e.message[lang]}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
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
              </div>
            </div>
          </section>

          <Panel title={t("cluster")} actions={<p className="hidden text-[11px] text-muted-foreground sm:block">{t("dragHint")}</p>}>
            <div className="relative h-[320px] bg-scene sm:h-[440px]">
              <ClientOnly fallback={null}>
                <Suspense
                  fallback={
                    <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
                      {t("loadingScene")}
                    </p>
                  }
                >
                  <ClusterScene
                    resources={resources}
                    revision={revision}
                    selectedId={selectedId}
                    onSelect={selectResource}
                    labels={{ outcome: outcomeLabels, clusterScoped: t("clusterScoped") }}
                  />
                </Suspense>
              </ClientOnly>
            </div>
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
                    {selected.results.length === 0 && learn && (
                      <p className="text-xs text-muted-foreground">{t("noResults")}</p>
                    )}
                    <ul className="space-y-2">
                      {selected.results.map((r, i) => (
                        <li key={i} className="rounded-md border p-2">
                          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                            <p className="truncate font-mono text-xs">
                              {r.policy}
                              {r.rule !== r.policy ? ` / ${r.rule}` : ""}
                            </p>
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
                  </div>
                )}
              </div>
            </Panel>

            <Panel title={`${t("allResources")} (${resources.length})`}>
              <ul className="max-h-[420px] divide-y overflow-auto overscroll-contain" data-testid="resource-list">
                {sorted.map((r) => (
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
                        <span className="block truncate font-mono text-xs">
                          {r.namespace ? `${r.namespace}/` : ""}
                          {r.name}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">{r.kind}</span>
                      </span>
                      <span className={cn("shrink-0 text-[11px] font-medium", OUTCOME_META[r.outcome].text)}>
                        {t(OUTCOME_META[r.outcome].label)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>

          {evaluation && (
            <section className="rounded-lg border bg-card p-3 text-xs">
              <p className="font-display text-sm font-semibold">{t("policies")}</p>
              <ul className="mt-1.5 space-y-1">
                {evaluation.policies.map((p) => (
                  <li key={`${p.kind}-${p.name}`} className="font-mono">
                    {p.kind}/{p.name}
                    <span className="font-sans text-muted-foreground">
                      {" "}
                      · {p.rules} {t("rulesWord")} · {p.types.map((x) => TYPE_LABEL[x].label).join(", ")}
                      {p.actions.length ? ` · ${p.actions.map((a) => ACTION_LABEL[a]).join(", ")}` : ""}
                    </span>
                  </li>
                ))}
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
    </div>
  );
}
