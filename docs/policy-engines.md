# Adding policy engines

Policy Builder currently supports a Kyverno-focused simulation through an adapter contract. Other policy formats are not implemented yet; this document describes the implemented contract and the contribution path.

## Engine adapter contract

`src/lib/engines/` defines the seam between the UI and a policy technology:

- `types.ts` — `EngineAdapter`: `{ id, label, supports(policyYaml), evaluate(input) }`. Adapters are pure and local: they never touch the network, and unsupported input must come back as `error` rule results or run warnings, never a silent pass.
- `kyverno.ts` — the first adapter, wrapping `src/lib/kyverno/engine.ts` (`runEngine`).
- `index.ts` — the registry (`ENGINES`), `selectEngine()` (first adapter that claims the policy YAML, Kyverno as fallback) and `evaluateWithEngine()`, which the studio calls instead of the engine directly.

## Adding a second engine

1. Implement `EngineAdapter` in `src/lib/engines/<name>.ts` with its own fixtures (positive, negative, malformed, unsupported).
2. Register it in `ENGINES` ahead of the fallback if it should claim its documents first.
3. Keep its logic out of React and the 3D scene; translate all user-facing messages to Vietnamese and English.
4. Cross-check behavior against the upstream implementation with versioned fixtures (see [supported behavior](supported-behavior.md)); list divergences in the docs.

## Current structure

- `src/lib/kyverno/engine.ts`: parsing, evaluation, and scoring.
- `src/lib/kyverno/pattern.ts` and `cel.ts`: Kyverno-specific matching and CEL.
- `src/lib/kyverno/types.ts`: current evaluation and resource types.
- `src/lib/kyverno/samples.ts`: example inputs.
- `src/components/studio/`: editing and simulation interface.
- `src/components/scene/ClusterScene.tsx`: 3D visualization of results.
- `src/test/kyverno-engine.test.ts`: evaluation tests.

The YAML text is the source of truth. The simulator runs locally in the application and must distinguish unsupported or unknown behavior from a passing result. A simulation is not proof of actual admission-controller behavior.

## Suggested contribution process

1. Open an issue describing the policy technology, supported versions and scope. Identify which behavior will not be simulated.
2. Propose common input and result contracts, with adapter-specific logic in a separate module. Do not assume Kyverno rule types or results fit every engine.
3. Add versioned sample policies, resources and context as needed, along with positive, negative, malformed and unsupported cases. Where possible, compare behavior with the upstream policy engine using reproducible fixtures.
4. Integrate engine selection and translate UI messages into Vietnamese and English. Keep evaluation separate from React and 3D rendering.
5. Document limitations and add tests before opening the pull request. Coordinate architectural changes in the issue before creating a broad plugin system.

Treat samples and evaluation input as untrusted. Do not execute arbitrary policy code in the browser, send input to third parties, or introduce remote execution without an explicit design and security review.
