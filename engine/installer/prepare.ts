/**
 * Gathers what Inno Setup needs to build the Windows setup, into `engine/installer/build/`:
 *   - `node/`: node.exe (signed by the OpenJS Foundation) and its licence, from the latest
 *     Node.js 22 release, checked against nodejs.org's SHA256SUMS;
 *   - `downloads.iss`: the tool downloads pinned to exact URLs, sizes and SHA-256 sums;
 *   - `version.iss`: the version from package.json.
 * `engine.mjs` is put there by `npm run build:engine`. Run with Node 22.18+ (type stripping):
 *   node engine/installer/prepare.ts
 * Set GITHUB_TOKEN to avoid the GitHub API's anonymous rate limit.
 */
/* eslint-disable no-console -- a build script that reports what it pinned */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import {
  TOOLS,
  assetDigest,
  filesSection,
  nodeZipFromShasums,
  pickAsset,
  type PinnedDownload,
  type ReleaseAsset,
} from './plan.ts';

const here = import.meta.dirname;
const root = resolve(here, '..', '..');
const build = join(here, 'build');
const NODE_LINE = 'https://nodejs.org/dist/latest-v22.x';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const response = await fetch(url, { headers: { 'User-Agent': 'room-scanner-build', ...headers } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function prepareNode() {
  const { name, sha256: expected } = nodeZipFromShasums(await (await get(`${NODE_LINE}/SHASUMS256.txt`)).text());
  const zip = new Uint8Array(await (await get(`${NODE_LINE}/${name}`)).arrayBuffer());
  if (sha256(zip) !== expected) throw new Error(`${name}: SHA-256 mismatch`);
  const folder = name.replace(/\.zip$/, '');
  const files = unzipSync(zip, {
    filter: (f) => f.name === `${folder}/node.exe` || f.name === `${folder}/LICENSE`,
  });
  const out = join(build, 'node');
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'node.exe'), files[`${folder}/node.exe`]);
  await writeFile(join(out, 'LICENSE.txt'), files[`${folder}/LICENSE`]);
  console.log(`Node.js: ${name}`);
}

async function pinTools(): Promise<PinnedDownload[]> {
  const auth: Record<string, string> = process.env.GITHUB_TOKEN
    ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {};
  const releases = new Map<string, ReleaseAsset[]>();
  const pinned: PinnedDownload[] = [];
  for (const tool of TOOLS) {
    const key = `${tool.repo}@${tool.tag}`;
    if (!releases.has(key)) {
      const release = (await (
        await get(`https://api.github.com/repos/${tool.repo}/releases/tags/${tool.tag}`, auth)
      ).json()) as { assets: ReleaseAsset[] };
      releases.set(key, release.assets);
    }
    const asset = pickAsset(tool, releases.get(key) ?? []);
    let digest = assetDigest(asset);
    if (!digest) {
      // GitHub lists no checksum for older uploads: hash the official file once, here.
      digest = sha256(new Uint8Array(await (await get(asset.browser_download_url)).arrayBuffer()));
    }
    pinned.push({ tool, name: asset.name, url: asset.browser_download_url, size: asset.size, sha256: digest });
    console.log(`${tool.id}: ${asset.name} ${asset.size} bytes sha256:${digest}`);
  }
  return pinned;
}

async function main() {
  if (!existsSync(join(build, 'engine.mjs'))) throw new Error('Run `npm run build:engine` first');
  await rm(join(build, 'node'), { recursive: true, force: true });
  await prepareNode();
  await writeFile(join(build, 'downloads.iss'), filesSection(await pinTools()));
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
  await writeFile(join(build, 'version.iss'), `#define AppVersion "${version}"\r\n`);
  console.log(`Ready to build the setup for version ${version}`);
}

await main();
