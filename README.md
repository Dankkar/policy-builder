<p align="center">
  <img src="public/logo.png" alt="Policy Builder" width="320">
</p>

# Policy Builder

A static, browser-based workspace for writing and exploring Kubernetes policies. No cluster connection or kubeconfig is required. The current implementation focuses on **Kyverno**, with YAML editing and a 3D cluster simulation. Evaluation is a simulation and may not cover every Kyverno feature; unsupported behavior is reported rather than treated as a pass.

## Run locally

Install Node.js 22 and Bun 1.3.5, then:

```sh
git clone https://github.com/newnol/policy-builder.git
cd policy-builder
bun install --frozen-lockfile
bun run dev
```

Use `bun run lint`, `bun run test`, and `bun run build` to validate changes. See [contributing](CONTRIBUTING.md) for the pull request workflow, [policy engines](docs/policy-engines.md) for the proposed path to supporting other policy technologies, and [supported policy behavior](docs/supported-behavior.md) for the simulation's support matrix against Kyverno. Everything you paste stays in your browser — see [local data & privacy](docs/local-data.md).

## Roadmap

See the [product roadmap](docs/roadmap.md) for cluster navigation, workload icons, policy engines and future integrations.

## Deployment

The production site is a static SPA. Policy evaluation runs in the browser without an application API or cluster connection. See [deployment](docs/deployment.md) for Vercel and other static hosts.

## License

[MIT](LICENSE).
