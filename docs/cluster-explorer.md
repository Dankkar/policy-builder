# Cluster explorer

The explorer visualizes the last successfully applied YAML as a simulation. It does not connect to Kubernetes or observe live events. The score describes the full evaluation; filters affect only the visible scene and resource list.

- Collapse/reopen the editor and adjust its width by dragging the vertical split handle on desktop (double-click to reset). Existing drafts stay mounted. On smaller screens the workspace stacks vertically.
- Search and filter by group, resource kind and outcome. Group by namespace or by `spec.nodeName`; a pod without a node is placed in **No node**, and non-pod resources are grouped separately. Owner references shown in details are supplied metadata, not inferred ownership.
- Drag to orbit, use the wheel to zoom, right-drag to pan, and use **Fit view** to reset the camera. Select a resource in the scene or list to open its YAML. Camera focus eases toward it; reduced-motion settings disable that easing.
- Above 200 visible resources, the 3D scene uses group blocks to reduce rendering work. Select a block to filter that group. The list still exposes all matches in pages of 100, and the header shows filtered and total counts. Filter further when a group is still too large for individual blocks.
- Workload icons use a small local generic glyph set. Recognition uses the `app.kubernetes.io/name` label or exact image repository name. Conflicts and ambiguous multi-container images use a generic icon. This is a hint, not verification of the service; no remote lookup is performed.

## Workload icon catalog

The catalog is deterministic and fully local; resolution order and fallbacks are defined in `src/lib/kyverno/workload-icon.ts` and locked by `src/test/workload-icon.test.ts`.

- **Glyphs.** postgresql, redis, nginx, grafana plus a generic box. The glyphs are [Lucide](https://lucide.dev) icons (ISC license) bundled via `lucide-react`; no icon assets are fetched at runtime. Each glyph is paired with a text label and outcome badge, so status stays readable without the icon (color is never the only signal).
- **Matching evidence.** A resource is identified by the `app.kubernetes.io/name` label, or by the exact image repository name (registry, port, tag and digest are ignored). The chosen evidence is shown next to the icon in details.
- **Fallbacks.** Conflicting label/image evidence, multiple different known images, or unknown sidecars all resolve to the generic icon with evidence `ambiguous` or `unknown`. Unknown input never throws.
- **Overrides.** Per-resource icon overrides are tracked on the [product roadmap](roadmap.md); until then the deterministic metadata-based resolution above is the only source, and resource YAML is never modified.

## Scale and motion

`src/test/fixtures/large-cluster.ts` produces repeatable synthetic data, and a test checks that layout retains 1,000 resources. This is a correctness test, not a frame-rate benchmark. Measure FPS, interaction latency and memory in real browsers and on representative hardware before claiming a supported cluster size. The scene uses bounded labels and aggregation, but the YAML engine and layout still process all resources on the main thread.
