# Product roadmap

Status: proposed · Maintainer: project community · Dates and release numbers are intentionally not committed.

Policy Builder helps people understand how policies affect Kubernetes resources. The near-term priority is a responsive, navigable cluster overview that connects a simulated policy result back to the original YAML. Longer term, the project can support additional policy technologies through well-defined adapters.

## What exists today

- The application evaluates pasted Kyverno policy, resource and context YAML locally and renders simulated results.
- The scene groups resources by namespace, colors them by outcome and lets users select resources. The current camera fits the scene but does not support zoom or pan.
- Selecting a resource opens the resources editor at its matching YAML; the source of truth remains the YAML draft.
- The project does not currently connect to a live cluster, model node placement, infer service icons, or provide a generic policy-engine plugin interface.

A simulated outcome is not an observed event or proof of a live cluster's state. Terms such as “flagged” below mean resources with simulated blocked, audited, warned, or unknown outcomes, not necessarily security alerts.

## Product principles

1. Make the overall situation legible first, then provide details on demand.
2. Preserve drafts, selected resources and camera context while users navigate.
3. Show unknown and unsupported semantics explicitly; never silently mark them as passing.
4. Keep evaluation and layout logic independent of the UI and 3D renderer.
5. Avoid requiring cluster credentials or sending pasted YAML to an external service.
6. Provide a usable list and keyboard controls alongside the 3D view; color alone must not convey outcome.

## Milestone 1 — Workspace and navigation

**Goal:** Give the cluster view enough space and make it easy to reach flagged resources.

- [ ] Add an editor toggle with expanded and collapsed states. Collapsing must preserve draft text, selected tab, cursor/scroll where feasible and unsaved indicators; add a keyboard-accessible reopen control.
- [ ] Add a draggable editor width on desktop with sensible minimum/maximum sizes and a reset button. On smaller screens use a drawer or stacked layout instead of a narrow resizable pane.
- [ ] Keep scene, editor and page scroll behavior predictable; do not intercept browser zoom or trap keyboard focus.
- [ ] Enable pan, zoom and orbit with clear controls, reset/fit-to-view, and zoom limits. Camera state should not reset on unrelated UI changes or while resizing the editor.
- [ ] Add a flagged-resource list and controls to focus the camera on a selected resource or namespace. Selecting it still opens the relevant YAML and details.
- [ ] Preserve the current outcome legend, list selection and reduced-motion behavior.

**Acceptance:** With a sample containing several namespaces and flagged resources, a user can collapse and reopen the editor without losing an unsaved edit; zoom/pan/reset the scene; and locate a flagged pod from both the list and scene using pointer and keyboard-accessible controls.

## Milestone 2 — Large-cluster overview

**Goal:** Keep the scene understandable when resource counts grow.

- [ ] Create deterministic synthetic fixtures for small, medium and large clusters. Include many namespaces, multiple nodes, duplicate pod names in different namespaces and mixed outcomes.
- [ ] Add search and filters for name, namespace, resource kind and outcome, plus a one-click flagged-only view. Show active filters and match counts; distinguish hidden from missing resources.
- [ ] Introduce overview and detail levels: aggregate distant/dense resources by namespace or node with outcome counts, then expand on selection or zoom. Offer a list fallback for devices where WebGL is unavailable.
- [ ] Add overview/minimap and navigation breadcrumbs if usability testing confirms they help; define their interaction with active filters.
- [ ] Profile render and interaction costs using the synthetic fixtures; consider instancing, shared geometries, culling, bounded labels and on-demand rendering based on measured bottlenecks.
- [ ] Measure frame rate, interaction latency, load time and memory on a documented reference machine and browser. Establish budgets after the first baseline; do not promise a maximum cluster size before measurement.
- [ ] Test resize, search, selection and navigation with large datasets and reduced-motion settings.

**Acceptance:** Users can identify and focus flagged resources without searching manually through the scene. Benchmark results, fixture sizes and hardware are documented, with no silent resource truncation.

## Milestone 3 — Nodes and workload topology

**Goal:** Explain where resources are placed, without inventing topology.

- [ ] Extend the input model to preserve relevant pod metadata and node placement (`spec.nodeName`), distinguishing unscheduled pods and missing node information.
- [ ] Allow optional Node YAML and group or filter by node as an alternative to namespace. A node view must use actual input data, not inferred scheduling.
- [ ] Model ownership separately from placement: distinguish Pod, Deployment, ReplicaSet, StatefulSet, DaemonSet and Job when owner references or supplied resource objects provide evidence.
- [ ] Show explicit “unknown / not provided” states; avoid assuming a Service exists merely because a pod image resembles a service.
- [ ] Document whether topology is snapshot data or a simulation input, and validate expected behavior for incomplete and inconsistent manifests.

**Acceptance:** A pod with `spec.nodeName` appears under the supplied node; missing or unscheduled placement is visibly separate. Ownership and policy outcome remain traceable to the input.

## Milestone 4 — Service and workload icons

**Goal:** Make common workloads easier to recognize without implying a false identity.

- [ ] Add a generic Kubernetes/workload icon for every resource and optional recognizable application icons (for example PostgreSQL, Redis, nginx and Grafana).
- [ ] Build a deterministic, testable resolver with evidence and confidence. Proposed precedence: explicit user-provided override > documented Kubernetes application labels > image repository/name heuristic > generic icon. Image tags and digests must be parsed separately; do not match arbitrary substrings.
- [ ] Define conflict behavior: if labels, multiple containers or images disagree, show a generic/multi-container icon and make the evidence inspectable. Do not silently pick a misleading brand.
- [ ] Keep identity separate from outcome: retain color/shape/badge indicators for blocked, audited, warned, unknown and other states even when an icon is shown.
- [ ] Ship a small reviewed local icon registry, accessible text labels and a generic fallback. Document each icon's source, license and attribution; do not download icons or send workload names to external services at runtime.
- [ ] Allow contributors to propose mappings with positive, negative, ambiguous and multi-container fixtures; make manual overrides possible without modifying YAML or losing them unexpectedly.

**Acceptance:** Known, unknown and ambiguous workloads all display understandable labels; icon choice can be explained and never changes the simulated policy outcome. Multi-container and namespace-conflict cases are tested.

## Milestone 5 — Policy engines and contribution ecosystem

**Goal:** Make new policy types feasible without coupling them to Kyverno or the 3D scene.

- [ ] Define and review a versioned engine contract for capabilities, validation, evaluation, source locations, diagnostics and unknown/unsupported results.
- [ ] Extract a UI-neutral shared resource/result model and wrap Kyverno in an adapter without changing current behavior. Maintain regression fixtures.
- [ ] Pick a second policy technology through a community proposal and ship a narrow, documented adapter with cross-checked fixtures against its upstream engine where feasible.
- [ ] Provide a contributor guide, sample adapter, issue template, compatibility matrix, test fixtures and documented limitations. Treat policy inputs and contributed plugins as untrusted.
- [ ] Design extension packaging and versioning only after at least two real adapters reveal common needs.

**Acceptance:** Two distinct engines can be selected and tested through the same workspace, with explicit capability boundaries. An adapter failure cannot be shown as a successful policy evaluation.

## Milestone 6 — Optional cluster integration

**Goal:** Explore real cluster snapshots only after the local workflow is reliable.

- [ ] Evaluate opt-in import of sanitized Kubernetes manifests or a local snapshot first; specify exactly which resources and fields are needed.
- [ ] Separately propose any live integration: authentication, minimal read-only access, threat model, redaction, retention, permission scope and a clear boundary between live state and simulation.
- [ ] Do not upload credentials or cluster data to a hosted service by default. Keep offline/local mode supported.
- [ ] If real policy reports are introduced, label observed reports and simulated results separately, including source and freshness.

**Acceptance:** A reviewed design and privacy model exist before integration work; users can tell what data is read, where it goes and whether a result is simulated or observed.

## Suggested first contributions

| Priority | Suggested issue | Depends on | Definition of done |
| --- | --- | --- | --- |
| P0 | Collapsible editor | None | Draft survives toggle; accessible control; desktop and mobile behavior tested. |
| P0 | Camera pan, zoom and reset | None | Controls and limits work; no reset on selection or pane resize. |
| P0 | Flagged-only filter and focus | Camera navigation | Count, list and scene agree; unknown outcomes remain distinct. |
| P1 | Synthetic cluster fixtures and benchmark | None | Reproducible datasets and documented baseline on named hardware. |
| P1 | Node-aware grouping | Data model proposal | Actual nodeName used; missing placement clearly visible. |
| P1 | Local icon resolver and registry | Resource metadata design | Explicit precedence, generic fallback, attribution and tests. |
| P2 | Shared engine adapter contract | Maintainer design review | Versioned contract and Kyverno regression coverage. |

Priorities describe intended order, not a promise of dates. See [contribution guidelines](../CONTRIBUTING.md), [policy-engine notes](policy-engines.md), and [deployment guidance](deployment.md). Propose changes through an issue before implementing a large architectural feature.
