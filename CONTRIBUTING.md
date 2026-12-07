# Contributing

Thank you for helping build Policy Builder. Issues and pull requests are welcome.

## Development

Use Node.js 22 and Bun 1.3.5, matching CI. Fork and clone the repository, then:

```sh
bun install --frozen-lockfile
bun run dev
```

Before opening a pull request, run:

```sh
bun run lint
bun run test
bun run build
```

Open a pull request against `main` with a description of the problem, approach, and validation. Include screenshots for interface changes. CI runs on pull requests, including forks; it does not require deployment credentials. Discuss substantial changes in an issue first.

## Contributing a policy type

The current application implements Kyverno only. It is not yet a generic plugin system. See [Policy engines](docs/policy-engines.md) for the current architecture and a proposed path for adding new policy types. Please include positive and negative examples, tests for unsupported behavior, and documentation of limitations. Avoid reporting a successful simulation for semantics the engine does not implement.

Keep user-facing messages available in both Vietnamese and English. Do not include secrets, sensitive cluster data, or proprietary policies in examples or tests.
