# Supported policy behavior

The browser simulator implements a subset of Kyverno admission semantics. This matrix is the public evidence of what matches upstream; the fixtures in `src/test/fixtures/kyverno-matrix.ts` encode the expected outcomes and run in CI via `src/test/support-matrix.test.ts`. Expected outputs mirror **Kyverno CLI v1.13.x** behavior for `kyverno.io/v1` and `policies.kyverno.io/v1`. The static app always evaluates locally — the CLI is only a development-time reference, never a runtime dependency.

## Kyverno v1 (`kyverno.io/v1` ClusterPolicy/Policy)

| Behavior | Status | Notes |
| --- | --- | --- |
| `validate` with `pattern` / `anyPattern` / deny rules | Supported | Pattern anchors and operators covered in `pattern.ts` |
| `validate` with CEL `expression` | Partial | Common CEL operators; complex expressions may be unsupported |
| `validationFailureAction` Enforce / Audit / Warn | Supported | Enforce rejects, Audit reports, Warn warns |
| `mutate` with `patchStrategicMerge` | Supported | Runs before validate, matching admission order |
| `mutate` with `patchesJson6902`, `foreach`, `targets` | Unsupported | Rule result is `error`; resource shows "not evaluated", never a silent pass |
| `generate` | Partial | Synchronous generate only |
| `verifyImages` | Partial | Signature checks against the context's `signedImages` list |
| Autogen for controller pod templates | Partial | Deployment/StatefulSet/DaemonSet/ReplicaSet/Job/CronJob templates are evaluated as Pods and marked `viaTemplate` |
| `foreach` in validate, preconditions, context API calls | Unsupported | Surfaced as `error` results and run warnings |

## CEL policies (`policies.kyverno.io/v1` ValidatingPolicy etc.)

| Behavior | Status | Notes |
| --- | --- | --- |
| `matchConstraints` resource/namespace selectors | Supported | |
| `validationActions` Deny / Audit / Warn | Supported | |
| `variables` + `expression` evaluation | Partial | Same CEL subset as above |

## Known divergences from upstream

- Autogen rules are not rewritten; controller templates are evaluated directly and flagged in the UI.
- Background scanning and PolicyReport generation are out of scope: Audit is reported as a simulated outcome only.
- `mutate` `patchesJson6902` and `foreach` are listed as Unsupported rather than approximated.

Anything not listed as Supported is reported as "not simulated" with status `error`, and the run is marked incomplete — the UI never shows a clean pass for a partially evaluated resource.
