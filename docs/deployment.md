# Deployment

Policy Builder currently uses TanStack Start and Nitro, including a server entry. Its standard build is not a verified static-only export. Do not upload the client assets alone to a static host and assume that routing works.

## Vercel

1. Import `newnol/policy-builder` into Vercel and connect the repository. Choose the TanStack Start framework if prompted.
2. Use Node.js 22. Use `bun install --frozen-lockfile` as the install command and `bun run build` as the build command. Leave the output directory at the framework default.
3. Vercel sets `VERCEL` during builds; `vite.config.ts` selects the Nitro Vercel preset for that environment. Preview deployments for pull requests and production deployments from `main` are managed by the Vercel Git integration, subject to its account and repository settings.
4. After the first deployment, check the homepage, language/mode switching, YAML editing and a sample simulation. Confirm preview and production use the intended branches.

No deployment token is required in GitHub Actions when using Vercel's Git integration. CI does not itself deploy or guarantee that Vercel waits for checks. Configure branch protection and deployment settings if deployments must depend on passing CI.

## Other providers / static hosting

The existing config defaults to a Cloudflare-oriented Nitro target. Other providers may require a different Nitro preset and provider-specific configuration. For a static-only host, first implement and test TanStack Start SPA/prerender mode, identify the actual build output and configure fallback routing. Verify all routes and browser-only components; do not assume the current build produces deployable static HTML. See the [TanStack Start deployment docs](https://tanstack.com/start/latest/docs/framework/react/guide/hosting) and [SPA mode docs](https://tanstack.com/start/latest/docs/framework/react/guide/spa-mode).
