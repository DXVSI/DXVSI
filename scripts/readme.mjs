#!/usr/bin/env node
// Writes README.md from profile.config.json. The terminal slices it shows are rendered
// by scripts/render.mjs and published to the output branch by the workflow.
//
// The slices float left (align="left"): floats stack without the line-height gaps that
// inline images get, so the window looks like one image while each package row links
// somewhere else.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(await readFile(path.join(ROOT, "profile.config.json"), "utf8"));
const base = `https://raw.githubusercontent.com/${config.login}/${config.login}/refs/heads/output/`;

function attr(text) {
  return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

const image = (file, alt) => `<img src="${base}${file}" width="100%" align="left" alt="${attr(alt)}">`;

const lines = [
  "<div>",
  image("terminal-top.svg", config.alt),
  ...config.list.projects.map((project) => {
    const url = project.url ?? `https://github.com/${config.login}/${project.repo}`;
    return `<a href="${attr(url)}">${image(`terminal-pkg-${project.slug}.svg`, `${project.slug}: ${project.summary}`)}</a>`;
  }),
  image("terminal-end.svg", ""),
  "</div>",
];

await writeFile(path.join(ROOT, "README.md"), `${lines.join("\n")}\n`);
console.log("Wrote README.md");
