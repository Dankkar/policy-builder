import { readFile, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const root = resolve("dist/client");
const html = await readFile(join(root, "index.html"), "utf8");
assert.match(html, /<html[\s>]/i, "SPA HTML shell is missing");
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)(?:[?#][^"]*)?"/g)];
assert.ok(assets.some(([, asset]) => asset.endsWith(".js")), "SPA shell has no JavaScript entry");
for (const [, asset] of assets) await access(join(root, asset));
const redirects = await readFile(join(root, "_redirects"), "utf8");
assert.match(redirects, /\/\*\s+\/index\.html\s+200/, "SPA fallback is missing");
console.log(`Static shell and ${assets.length} referenced assets exist in ${root}.`);
