import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { K8sStudio } from "@/components/k8s/K8sStudio";
import { Segmented } from "@/components/studio/parts";
import { Studio } from "@/components/studio/Studio";
import { makeT } from "@/lib/i18n";
import type { Mode } from "@/lib/k8s/types";
import type { Lang } from "@/lib/kyverno/types";

type AppTab = "kyverno" | "k8s";

interface StudioSearch {
  lang?: Lang;
  tab?: AppTab;
  mode?: Mode;
}

const toSearch = (lang: Lang, tab: AppTab, mode: Mode): StudioSearch => {
  const out: StudioSearch = {};
  if (lang === "en") out.lang = "en";
  if (tab === "k8s") {
    out.tab = "k8s";
    if (mode === "expert") out.mode = "expert";
  }
  return out;
};

const TITLE = "Kyverno Policy & Kubernetes Studio — học cluster 3D";
const DESCRIPTION =
  "Viết Kyverno policy hoặc thực hành Kubernetes (Control Plane, Deployment, Service, Ingress, NetworkPolicy, RBAC) với mô phỏng cluster 3D trực quan.";

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): StudioSearch =>
    toSearch(
      search["lang"] === "en" ? "en" : "vi",
      search["tab"] === "k8s" ? "k8s" : "kyverno",
      search["mode"] === "expert" ? "expert" : "learn",
    ),
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { property: "og:image", content: "/og-image.png" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: "/og-image.png" },
    ],
  }),
  component: Index,
});

function Index() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const lang: Lang = search.lang ?? "vi";
  const tab: AppTab = search.tab ?? "kyverno";
  const mode: Mode = search.mode ?? "learn";
  const t = useMemo(() => makeT(lang), [lang]);
  const [importedResources, setImportedResources] = useState<{ yaml: string; request: number } | null>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const go = (next: StudioSearch) => navigate({ to: ".", search: next, replace: true, resetScroll: false });

  const handleTabChange = (nextTab: AppTab) => {
    if (nextTab === "k8s") {
      setImportedResources(null);
    }
    go(toSearch(lang, nextTab, mode));
  };

  const handleOpenInKyverno = (manifestsYaml: string) => {
    setImportedResources((prev) => ({ yaml: manifestsYaml, request: (prev?.request ?? 0) + 1 }));
    go(toSearch(lang, "kyverno", mode));
  };

  const nav = (
    <Segmented<AppTab>
      label={t("appTabAria")}
      value={tab}
      onChange={handleTabChange}
      options={[
        { value: "kyverno", label: t("appTabKyverno") },
        { value: "k8s", label: t("appTabK8s") },
      ]}
    />
  );

  if (tab === "kyverno") {
    return (
      <Studio
        lang={lang}
        onLang={(next) => go(toSearch(next, tab, mode))}
        headerNav={nav}
        importedResources={importedResources}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-20 border-b bg-card">
        <div className="mx-auto flex max-w-[1900px] flex-wrap items-center gap-3 px-4 py-2.5">
          <div className="mr-auto min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">{t("k8sTitle")}</h1>
            <p className="truncate text-xs text-muted-foreground">{t("k8sTagline")}</p>
          </div>
          {nav}
          <Segmented<Mode>
            label={t("modeAria")}
            value={mode}
            onChange={(next) => go(toSearch(lang, tab, next))}
            options={[
              { value: "learn", label: t("modeLearn") },
              { value: "expert", label: t("modeExpert") },
            ]}
          />
          <Segmented<Lang>
            label={t("langAria")}
            value={lang}
            onChange={(next) => go(toSearch(next, tab, mode))}
            options={[
              { value: "vi", label: "Tiếng Việt" },
              { value: "en", label: "English" },
            ]}
          />
        </div>
      </header>
      <K8sStudio lang={lang} mode={mode} onOpenInKyverno={handleOpenInKyverno} />
    </div>
  );
}
