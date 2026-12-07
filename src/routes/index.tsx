import { createFileRoute } from "@tanstack/react-router";
import { Studio } from "@/components/studio/Studio";
import type { Lang, Mode } from "@/lib/kyverno/types";

interface StudioSearch {
  lang?: Lang;
  mode?: Mode;
}

const toSearch = (lang: Lang, mode: Mode): StudioSearch => {
  const out: StudioSearch = {};
  if (lang === "en") out.lang = "en";
  if (mode === "expert") out.mode = "expert";
  return out;
};

const TITLE = "Kyverno Policy Studio — viết policy, xem cluster 3D";
const DESCRIPTION =
  "Dán hoặc viết Kyverno policy (ClusterPolicy, ValidatingPolicy với CEL), lưu và xem trong cluster 3D tài nguyên nào bị chặn, bị ghi nhận, kèm điểm tuân thủ.";

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): StudioSearch =>
    toSearch(search["lang"] === "en" ? "en" : "vi", search["mode"] === "expert" ? "expert" : "learn"),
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
  const lang = search.lang ?? "vi";
  const mode = search.mode ?? "learn";
  const go = (next: StudioSearch) => navigate({ to: ".", search: next, replace: true, resetScroll: false });
  return (
    <Studio
      lang={lang}
      mode={mode}
      onLang={(next) => go(toSearch(next, mode))}
      onMode={(next) => go(toSearch(lang, next))}
    />
  );
}
