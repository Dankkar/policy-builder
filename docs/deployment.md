# Static deployment

Policy Builder is a browser application. Its production build generates a static SPA shell and assets in `dist/client`; policy evaluation happens in the browser and no Kubernetes connection is required. The build process uses Node, but the published site needs only a static file server.

## Build locally

```sh
bun install --frozen-lockfile
bun run build
node scripts/check-static.mjs
```

Serve `dist/client` with a static HTTP server. Configure it to serve existing files first and fall back to `/index.html` for other routes. Do not open `index.html` with `file://`: module loading requires HTTP. SPA mode does not make the app installable or guarantee offline operation: the site must first load all needed assets from the host.

## Vercel

Import the GitHub repository. `vercel.json` sets the install/build commands, static output directory and filesystem-first fallback; choose **Other** if the project asks for a framework. Vercel's Git integration can produce pull request previews and deploy `main` once the project is connected. CI does not configure or verify the external Vercel project. Deployments do not require an application server or GitHub deployment token.

## Cloudflare Pages and other hosts

Use build command `bun run build`, output directory `dist/client`, Node 22, and Bun 1.3.5. The generated `_redirects` file provides a filesystem-first SPA fallback on platforms that support Netlify/Cloudflare Pages redirects. On another host configure equivalent behavior explicitly and check that missing JS/CSS assets are not mistakenly served as HTML. Test the root page, `?lang=en&mode=expert`, a refresh, and browser navigation after deployment.

## Data and limitations

Policy, resource, and context drafts are processed in the browser and are not submitted to an app API. The public static host still receives ordinary requests for application assets and may log IP addresses or requests; browser extensions and local device software are outside the application's control. The simulator does not cover every Kyverno behavior, so unsupported results must not be presented as a real cluster verdict.
