# Policy Builder

A visual workspace for writing and exploring Kubernetes policies. The current implementation focuses on **Kyverno**, with YAML editing and a 3D cluster simulation. Evaluation is a simulation and may not cover every Kyverno feature; unsupported behavior is reported rather than treated as a pass.

## Run locally

Install Node.js 22 and Bun 1.3.5, then:

```sh
git clone https://github.com/newnol/policy-builder.git
cd policy-builder
bun install --frozen-lockfile
bun run dev
```

Use `bun run lint`, `bun run test`, and `bun run build` to validate changes. See [contributing](CONTRIBUTING.md) for the pull request workflow and [policy engines](docs/policy-engines.md) for the proposed path to supporting other policy technologies.

## Roadmap

See the [product roadmap](docs/roadmap.md) for cluster navigation, workload icons, policy engines and future integrations.

## Deployment

The project currently uses TanStack Start with Nitro and a server entry. See [deployment](docs/deployment.md) for Vercel setup and static-hosting considerations.

## License

[MIT](LICENSE).
