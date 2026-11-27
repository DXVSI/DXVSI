#!/usr/bin/env node
// Turns the GitHub avatar into the pixel logo drawn next to the fastfetch output.
// Needs ImageMagick (`magick`). Run again after changing the avatar:
//   node scripts/logo.mjs [image-file]
// Without a file it downloads the current avatar of the configured login.

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(await readFile(path.join(ROOT, "profile.config.json"), "utf8"));
const { columns, rows, crop } = config.fastfetch.logo;

let source = process.argv[2];
let workDir;
if (!source) {
  workDir = await mkdtemp(path.join(tmpdir(), "profile-logo-"));
  source = path.join(workDir, "avatar");
  const response = await fetch(`https://github.com/${config.login}.png?size=460`);
  if (!response.ok) {
    throw new Error(`Avatar download failed: ${response.status}`);
  }
  await writeFile(source, Buffer.from(await response.arrayBuffer()));
}

// Each text row holds two pixel rows, the way chafa draws images with half blocks.
const height = rows * 2;
const text = execFileSync(
  "magick",
  [source, "-gravity", "center", "-crop", crop, "+repage", "-resize", `${columns}x${height}!`, "-depth", "8", "txt:-"],
  { encoding: "utf8" },
);
const pixels = Array.from({ length: height }, () => Array(columns).fill(null));
for (const line of text.split("\n")) {
  const match = line.match(/^(\d+),(\d+):\s*\((\d+(?:\.\d+)?),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)/);
  if (match) {
    const [x, y, ...rgb] = match.slice(1).map(Number);
    pixels[y][x] = `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  }
}
if (pixels.some((row) => row.includes(null))) {
  throw new Error("ImageMagick output is missing pixels");
}

await writeFile(path.join(ROOT, "assets/logo.json"), `${JSON.stringify(pixels.map((row) => row.join(" ")), null, 1)}\n`);
if (workDir) {
  await rm(workDir, { recursive: true });
}
console.log(`Wrote assets/logo.json: ${columns}x${height} pixels`);
