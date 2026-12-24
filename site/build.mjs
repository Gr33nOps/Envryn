#!/usr/bin/env node
// Builds the static website into site/dist. No dependencies.
//
//   node site/build.mjs
//
// Two things are filled in so the page cannot drift from the product:
//   - the version and download sizes, from the latest GitHub release when
//     GITHUB_TOKEN is set (as in CI), otherwise from site/release.json;
//   - the key-recognition rules, read out of the Rust source the app uses.

import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const dist = path.join(here, "dist");
const repo = "Gr33nOps/Envryn";
const read = (file) => readFileSync(path.join(here, file), "utf8");

async function latestRelease() {
  const saved = JSON.parse(read("release.json"));
  if (!process.env.GITHUB_TOKEN) return saved;
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` },
  });
  if (!response.ok) throw new Error(`Could not read the latest release: ${response.status}`);
  const release = await response.json();
  const size = (ending) => {
    const asset = release.assets.find(({ name }) => name.endsWith(ending));
    if (!asset) throw new Error(`${release.tag_name} has no file ending in ${ending}`);
    return asset.size;
  };
  return {
    tag: release.tag_name,
    setup: size("_x64-setup.exe"),
    msi: size("_x64_en-US.msi"),
    apk: size("_android-universal.apk"),
  };
}

function recognitionRules() {
  const source = readFileSync(
    path.join(here, "..", "crates", "envryn-core", "src", "classify.rs"),
    "utf8",
  );
  const between = (start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`classify.rs no longer contains ${start}`);
    return source.slice(from, to);
  };
  const matches = (text) =>
    [...text.matchAll(/\(\s*"([^"]+)",\s*m\(SecretKind::(\w+), Some\("([^"]+)"\)\),?\s*\)/g)].map(
      ([, prefix, kind, provider]) => [prefix, kind, provider],
    );
  const prefixes = matches(between("const PREFIX_RULES", "\n];"));
  const schemes = matches(between("const SCHEME_RULES", "\n];"));
  const names = [
    ...between("const PREFIX_NAMES", "\n];").matchAll(/\("([^"]+)", "([^"]+)"\)/g),
  ].map(([, prefix, name]) => [prefix, name]);
  const providers = {};
  for (const [, keys, name] of between("fn provider_name", "_ => return None").matchAll(
    /((?:"[^"]+"(?: \| )?)+) => "([^"]+)"/g,
  )) {
    for (const [, key] of keys.matchAll(/"([^"]+)"/g)) providers[key] = name;
  }
  if (prefixes.length < 50 || schemes.length < 10 || names.length < 10) {
    throw new Error("classify.rs changed shape; update recognitionRules()");
  }
  return { prefixes, schemes, names, providers };
}

const release = await latestRelease();
const version = release.tag.replace(/^v/, "");
const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;
const base = `https://github.com/${repo}/releases/download/${release.tag}`;
const values = {
  version,
  setup: `${base}/Envryn_${version}_x64-setup.exe`,
  msi: `${base}/Envryn_${version}_x64_en-US.msi`,
  apk: `${base}/Envryn_${version}_android-universal.apk`,
  sums: `${base}/SHA256SUMS.txt`,
  setupSize: megabytes(release.setup),
  msiSize: megabytes(release.msi),
  apkSize: megabytes(release.apk),
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(path.join(here, "public"), dist, { recursive: true });

const rules = `export default ${JSON.stringify(recognitionRules())};\n`;
const assets = {
  "style.css": read("src/style.css"),
  "main.js": read("src/main.js"),
  "rules.js": rules,
};
const hash = createHash("sha256").update(Object.values(assets).join("")).digest("hex").slice(0, 10);
for (const [name, text] of Object.entries(assets)) {
  writeFileSync(path.join(dist, name), text.replaceAll("__HASH__", hash));
}

for (const page of readdirSync(path.join(here, "src")).filter((name) => name.endsWith(".html"))) {
  const html = read(`src/${page}`)
    .replaceAll("__HASH__", hash)
    .replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (!(key in values)) throw new Error(`${page}: unknown value ${key}`);
      return values[key];
    });
  writeFileSync(path.join(dist, page), html);
}
console.log(`Built site/dist for Envryn ${version}`);
