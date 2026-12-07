# Product roadmap

Status: active · Maintainer: project community · Dates and release numbers are intentionally not committed.

Policy Builder helps engineers author, test, and understand how Kubernetes policies affect manifests before those changes reach a cluster. Every parse, simulation, and visualization runs strictly inside the browser with zero cluster credentials or backend transmission.

## Product vision & positioning

**Core role:** A **zero-trust, browser-local Kubernetes policy workbench** tailored for platform engineers, security teams, and GitOps workflows (Flux, Argo CD, Helm, Kustomize). Instead of discovering admission rejections only after opening a pull request or syncing a live cluster, users test policy packs and real resource folders side by side and inspect the blast radius visually.

Three architectural pillars differentiate the project:

1. **Zero-trust privacy by design:** Manifests and policies stay in browser memory; secrets' `data` values are never rendered or transmitted, enforced by automated Chromium network-exfiltration tests in CI.
2. **Spatial impact + direct YAML traceability:** A 3D overview coupled with searchable tables and line-accurate editor jumps makes blocked, mutated, and generated resources legible at a glance.
3. **Honest simulation semantics:** Unsupported policy features never silently pass — every rule gap surfaces explicitly as an unsimulated error with an incomplete-evaluation banner.

## What exists today

- **Multi-file browser workspace:** Vertical `Policy`, `Resources`, and `Context` file-tab sidebar (`WorkspaceFiles`), local YAML/folder import with a pre-apply review panel, non-destructive built-in example policy insertion (`examples/<id>.yaml`), per-file and per-policy toggles, inline rename/dirty-delete guards, and versioned `.json` workspace export/import.
- **Streamlined Studio UI:** Single focused workspace layout (without separate Learn/Expert mode toggles), collapsible YAML editor preserving unsaved drafts, draggable split-pane resizer on desktop, stacked mobile layout, interactive outcome filter pills, and full Vietnamese / English localization.
- **3D & accessible cluster explorer:** Grouping by namespace or `spec.nodeName`, search and filters (group, kind, outcome, flagged-only), auto-fit overview camera, jump-to-YAML for both resources and policy rules, deterministic local workload icons, aggregation for >200 visible resources, and full list/details parity when WebGL is unavailable.
- **Local Kyverno engine behind an adapter contract:** Supports `kyverno.io/v1` (`validate`, `mutate`, `generate`, `verifyImages`, controller pod template autogen) and `policies.kyverno.io/v1` (`ValidatingPolicy` CEL) via `src/lib/engines/`, ordered per-resource rule traces, before/after mutation YAML diffs, input-size and stale-run guards, and automated Vitest + Chromium smoke CI.

A simulated outcome is not an observed event or proof of a live cluster's state. Terms such as "flagged" refer to simulated `blocked`, `audited`, `warned`, or `unknown` outcomes.

## Product principles

1. Make the overall situation legible first, then provide details on demand.
2. Preserve drafts, selected resources, and camera context while users navigate.
3. Show unknown and unsupported semantics explicitly; never silently mark them as passing.
4. Keep evaluation and layout logic independent of the UI and 3D renderer.
5. Avoid requiring cluster credentials or sending pasted YAML to an external service.
6. Provide a usable list and keyboard controls alongside the 3D view; color alone must not convey outcome.

---

## Completed & in-progress foundation (Milestones 1–5)

### Milestone 1 — Workspace and navigation (`#1`–`#11`)

- [x] Collapsible editor preserving drafts, cursor/selection readiness, and unsaved indicators (`#3`, PRs #37–#39).
- [x] Draggable split-pane editor width on desktop with double-click reset and stacked mobile layout (PR #39).
- [x] Predictable pan, zoom, orbit, auto-fit overview camera, and Fit View reset without resetting on selection (PR #37).
- [x] Multi-file workspace (`Policy` / `Resources` / `Context`), folder import review, jump-to-YAML on rules and resources, per-policy toggles, and versioned JSON export/import (PRs #24, #31, #33, #34, #37, #38, #40).
- [ ] Complete a hands-on accessibility & usability pass across desktop, mobile, empty, invalid YAML, and dense-cluster flows (`#2`).

### Milestone 2 — Large-cluster overview (`#14`, `#15`)

- [x] Deterministic synthetic 1,000-resource fixtures (`src/test/fixtures/large-cluster.ts`), search/filters, flagged-only view, >200 group aggregation, and WebGL-free fallback (PRs #30, #35).
- [ ] Run real YAML parsing and evaluation in a Web Worker with cancellation so large GitOps folders never block typing (`#14`).
- [ ] Capture repeatable real-browser FPS, frame-time, and memory benchmarks and optimize 3D rendering bottlenecks (`#15`).

### Milestone 3 — Nodes and workload topology (`#16`)

- [x] Node placement (`spec.nodeName`), missing/unscheduled states, controller `viaTemplate` markers, owner links, and `Namespace` / `Node` grouping (PR #25).

### Milestone 4 — Service and workload icons (`#17`)

- [x] Deterministic local icon catalog (`postgresql`, `redis`, `nginx`, `grafana`, generic fallback) with inspectable matching evidence and regression tests (PR #27).
- [ ] Per-resource manual icon overrides stored in workspace metadata without altering resource YAML.

### Milestone 5 — Policy engines & Kyverno accuracy (`#12`, `#18`)

- [x] Versioned `EngineAdapter` contract in `src/lib/engines/` wrapping Kyverno without UI/3D coupling (`#18`, PR #32).
- [x] Versioned upstream-parity fixture matrix for Kyverno v1 & CEL `ValidatingPolicy` and before/after mutation diffs (`#8`, `#12`, PRs #26, #29).
- [ ] Add a second policy technology adapter validated against upstream fixtures (`#18`).

---

## Next phases (Milestones 6–9)

### Milestone 6 — Scale, reliability & opt-in persistence (Now · P0/P1)

**Goal:** Make multi-hundred-resource GitOps repositories feel instant, accessible, and safe against accidental tab reloads without compromising zero-trust privacy.

- **Off-main-thread engine (`#14`):** Move YAML parsing, matching, and layout computation into a Web Worker tied to `RunCoordinator` so edits stay responsive at 60 fps while large folders re-evaluate.
- **Measured 3D optimization (`#15`):** Benchmark 100 / 500 / 1,000-resource fixtures in Chromium; replace repetitive per-mesh draw calls with `THREE.InstancedMesh` / shared geometries and tuned label budgeting based on profile data.
- **End-to-end UX & a11y audit (`#2`):** Walk desktop, narrow mobile (`390px`), screen-reader, and keyboard-only journeys; file and resolve contrast, focus-trap, or announcement gaps.
- **Strict TypeScript CI gate:** Resolve the remaining pre-existing type errors in `resource-location.ts`, `workload-icon.ts`, and `cluster-layout.test.ts` so `bunx tsc --noEmit` passes cleanly in CI with 0 errors.
- **Opt-in local draft recovery:** Keep in-memory ephemerality as the strict privacy default (`docs/local-data.md`), while offering an explicit user-enabled toggle for IndexedDB draft persistence (and optional File System Access API local directory sync on supported Chromium browsers) with a one-click wipe.

**Acceptance:** Editing YAML in a 500-resource workspace maintains responsive keystrokes; benchmark methodology and metrics are documented; strict `tsc` runs in CI with zero errors; persistence remains opt-in only.

### Milestone 7 — Visual policy authoring, What-If diff & deeper Kyverno fidelity (Next · P1)

**Goal:** Help users write stronger policies and preview policy changes before rolling them out.

- **What-If impact diff mode:** Pin a baseline policy evaluation and visualize what flips (`+newly blocked`, `-newly compliant`, `severity changed`) in the Compliance Score, resource list, and 3D scene when tweaking rules or adding a new policy file.
- **Guided Rule Composer:** Add structured, non-destructive form builders that generate clean Kyverno YAML (`ClusterPolicy` and `ValidatingPolicy` CEL) for common controls (PSS profiles, allowed registries / digest enforcement, required metadata labels, resource requests/limits), with YAML remaining editable as the source of truth.
- **Remediation suggestions:** Pair blocked and audited rule results with concrete YAML fix snippets (`spec.containers[].securityContext`, missing labels, tag replacements) so developers know how to pass the check.
- **Higher Kyverno coverage:** Close high-frequency gaps tracked in [supported behavior](supported-behavior.md) — `mutate.patchesJson6902`, `foreach` loops in `validate` and `mutate`, rule `preconditions` / `deny.conditions`, `validate.podSecurity` subrules, and `MutatingPolicy` (CEL).

**Acceptance:** Every composer-generated policy validates cleanly and links to What-If impact deltas; `patchesJson6902`, `foreach`, and `preconditions` have fixture coverage matching upstream Kyverno CLI behavior.

### Milestone 8 — Multi-engine admission workbench (`#18` · Mid-Term · P2)

**Goal:** Prove and leverage the `EngineAdapter` abstraction across native Kubernetes and community policy standards.

- **Kubernetes `ValidatingAdmissionPolicy` (`admissionregistration.k8s.io/v1`):** Build a pure browser adapter reusing the existing `@marcbachmann/cel-js` evaluator to simulate native `ValidatingAdmissionPolicy` + `ValidatingAdmissionPolicyBinding` alongside Kyverno CEL policies.
- **Pod Security Admission (PSA) & future community adapters:** Evaluate namespace `pod-security.kubernetes.io/{enforce,audit,warn}` labels locally (Baseline / Restricted checks share logic cleanly with Milestone 7's `validate.podSecurity`), and explore narrow community adapters (such as OPA Gatekeeper constraint checks) when safe client-side evaluation is viable.
- **Cross-engine visibility:** Surface the active engine badge per policy document and show per-engine capability/version boundaries clearly in the UI.

**Acceptance:** Users can test Kyverno `ClusterPolicy`, Kyverno CEL `ValidatingPolicy`, and Kubernetes native `ValidatingAdmissionPolicy` side by side on the same manifests, with explicit unsupported-feature reporting.

### Milestone 9 — GitOps workflow exports & security topology overlays (Long-Term · P2/P3)

**Goal:** Connect browser exploration directly back to CI pipelines, code reviews, and broader cluster security context.

- **`kyverno test` CI bundle export:** Generate a downloadable archive (`kyverno-test.yaml`, policies, resources, values, expected results) so users can drop simulated checks directly into GitHub Actions or GitLab CI.
- **Compliance & PR report export:** Copy or download a Markdown summary for pull requests, a CSV resource matrix, or `PolicyReport` JSON locally.
- **Smarter GitOps repository import:** Automatically recognize and skip non-manifest files (`Chart.yaml`, `values.yaml`, `kustomization.yaml`) during folder import and smoothly unwrap `kind: List` snapshots (such as `kubectl get -A -o yaml` exports).
- **Richer platform icons & topology overlays:** Expand the local workload icon catalog for common CNCF infrastructure (Flux, Argo CD, Kyverno, Ingress-NGINX, Cert-Manager, Prometheus), add per-resource icon overrides without mutating YAML, and explore opt-in 3D overlays (`NetworkPolicy` isolation arcs, PSS compliance heatmaps).

---

## Product boundary — static browser app

The product is a static, browser-based policy workbench. Direct cluster connections, kubeconfig handling, live cluster agents, and application backends that ingest user YAML remain permanently out of scope. Users may paste or import manifests and sanitized snapshots as data, never live cluster credentials.

## Priority queue

| Priority | Track | Issue | Depends on | Definition of done |
| --- | --- | --- | --- | --- |
| Now (P0) | Desktop, mobile & keyboard UX/a11y audit | `#2` | None | Verified desktop/mobile/keyboard walkthrough findings filed and resolved. |
| Now (P1) | Web Worker evaluation & cancellation | `#14` | None | Large workspace evaluation runs off the main thread with stale cancellation tests. |
| Now (P1) | Real-browser 3D benchmarks & instancing | `#15` | `#2` | Documented 100/500/1,000-resource FPS baseline + measured 3D optimizations. |
| Now (P1) | Strict `tsc --noEmit` CI enforcement | — | None | 0 errors across the repo; `tsc --noEmit` added as a required CI step. |
| Next (P1) | What-If baseline diff & remediation hints | — | — | Diff score + 3D/list delta badges + suggested YAML patches for failures. |
| Next (P1) | Guided Kyverno Rule Composer + `foreach` / `patchesJson6902` | — | — | Visual rule builder outputting valid YAML + expanded Kyverno matrix tests. |
| Mid (P2) | Native `ValidatingAdmissionPolicy` (CEL) adapter | `#18` | `EngineAdapter` | Second real adapter running alongside Kyverno with upstream CEL fixtures. |
| Later (P2/P3) | `kyverno test` bundle & PR report export | — | — | Deterministic CLI-ready `kyverno-test.yaml` archive & Markdown/CSV export. |

Priorities express intended sequencing, not fixed delivery dates. See [contributing](../CONTRIBUTING.md), [policy engines](policy-engines.md), [supported behavior](supported-behavior.md), and [deployment](deployment.md) before proposing major architectural changes.
