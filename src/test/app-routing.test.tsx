import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("ignores removed mode search params on Kyverno tab and preserves supported lang", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    const route = router.routesById["/"];
    const validateSearch = route.options.validateSearch;
    if (typeof validateSearch !== "function") {
      throw new Error("Expected validateSearch to be a function");
    }
    expect(validateSearch({ lang: "en", mode: "expert" })).toEqual({ lang: "en" });
    expect(validateSearch({ lang: "vi", mode: "learn" })).toEqual({});
  });

  it("validates search params for tab=k8s, lang, and mode", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    const route = router.routesById["/"];
    const validateSearch = route.options.validateSearch;
    if (typeof validateSearch !== "function") {
      throw new Error("Expected validateSearch to be a function");
    }
    expect(validateSearch({ tab: "k8s", lang: "en", mode: "expert" })).toEqual({
      tab: "k8s",
      lang: "en",
      mode: "expert",
    });
    expect(validateSearch({ tab: "k8s", lang: "vi", mode: "learn" })).toEqual({ tab: "k8s" });
    expect(validateSearch({ tab: "unknown" })).toEqual({});
  });
});
