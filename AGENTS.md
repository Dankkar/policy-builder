<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- The source of truth is YAML text: the policy, the cluster resources and the context are edited as text and applied only on Save; do not add a form model beside it.
- Kyverno logic lives in `src/lib/kyverno/` as plain TypeScript with no React or three.js imports, so it stays unit-testable: `engine.ts` (parse + evaluate + score), `pattern.ts` (validate patterns, selectors, strategic merge), `cel.ts` (CEL), `layout.ts` (3D positions). Tests are in `src/test/kyverno-engine.test.ts`.
- The engine evaluates the pasted YAML itself, never a parallel description of it; a feature it cannot simulate must return a rule result with status `error` (shown as "not simulated"), never a silent pass.
- The 3D scene (`src/components/scene/ClusterScene.tsx`) only draws `layoutCluster()` and the engine's results; it and the CodeMirror editor are loaded with `React.lazy` behind `<ClientOnly>` because they need the browser.
- Labels in the 3D scene come from fixed pools of always-mounted tags that are hidden when unused: unmounting drei's `Html` logs React root errors.
- Every user-facing string is bilingual (`{ vi, en }`): UI strings in `src/lib/i18n.ts`, engine messages inline. Language and mode live in the URL search (`?lang=en&mode=expert`).
- Status colors are tokens in `src/styles.css`; the hex copies in `ClusterScene.tsx` must match them because WebGL materials cannot read CSS variables.
