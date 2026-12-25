#!/usr/bin/env node
// Renders the profile README images: one Konsole window with split panes, cut into
// horizontal slices so that every project row can be its own link in the README.
// Usage: GITHUB_TOKEN=... node scripts/render.mjs <output-dir>

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://api.github.com";

// GitHub shows a profile README 846 px wide, so this window is drawn at about 0.85 scale
// and its 16 px text ends up near the 13.6 px GitHub uses for code.
const WIDTH = 1000;
const FONT_SIZE = 16;
const LINE_HEIGHT = 22;
const BASELINE = 16;
// Hack advance width is 1233 units of a 2048 em.
const CELL = (FONT_SIZE * 1233) / 2048;
const PAD_X = 20;
const PAD_TOP = 12;
const PAD_BOTTOM = 10;
const TITLE_HEIGHT = 36;
const SPLITTER = 3;

// Konsole's Breeze colour scheme.
const C = {
  bg: "#232627",
  titlebar: "#31363b",
  splitter: "#16181a",
  edge: "#3b4045",
  fg: "#fcfcfc",
  key: "#a1a9b1",
  name: "#3daee9",
  num: "#fdbc4b",
  ok: "#1cdc9a",
};
const PALETTE = [
  ["#232627", "#ed1515", "#11d116", "#f67400", "#1d99f3", "#9b59b6", "#1abc9c", "#fcfcfc"],
  ["#7f8c8d", "#c0392b", "#1cdc9a", "#fdbc4b", "#3daee9", "#8e44ad", "#16a085", "#ffffff"],
];

const outDir = process.argv[2];
if (!outDir) {
  throw new Error("Usage: node scripts/render.mjs <output-dir>");
}
const token = process.env.GITHUB_TOKEN;
if (!token) {
  throw new Error("GITHUB_TOKEN is not set. In Actions pass secrets.GITHUB_TOKEN; locally use `gh auth token`.");
}

const config = JSON.parse(await readFile(path.join(ROOT, "profile.config.json"), "utf8"));
const logo = JSON.parse(await readFile(path.join(ROOT, "assets/logo.json"), "utf8")).map((row) => row.split(" "));
const fonts = {
  regular: (await readFile(path.join(ROOT, "assets/fonts/Hack-Regular-subset.woff2"))).toString("base64"),
  bold: (await readFile(path.join(ROOT, "assets/fonts/Hack-Bold-subset.woff2"))).toString("base64"),
};

const stats = await loadStats(config);
const terminal = buildTerminal(config, stats);

const readme = await readFile(path.join(ROOT, "README.md"), "utf8");
const missing = terminal.slices.filter((slice) => !readme.includes(`/output/${slice.file}`));
if (missing.length > 0) {
  throw new Error(`README.md does not reference ${missing.map((s) => s.file).join(", ")}. Run node scripts/readme.mjs.`);
}

await mkdir(outDir, { recursive: true });
for (const slice of terminal.slices) {
  await writeFile(path.join(outDir, slice.file), renderSlice(terminal, slice));
}
console.log(
  `Rendered ${terminal.slices.length} slices to ${outDir}: ${stats.contributions} contributions, ` +
    `${stats.repos} public repos, ${stats.stars} stars, ${stats.downloads} downloads.`,
);

// ---------------------------------------------------------------------------
// Data

async function api(url, init = {}) {
  const response = await fetch(url.startsWith("http") ? url : `${API}${url}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...init.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}: ${await response.text()}`);
  }
  return response;
}

async function paginate(url) {
  const items = [];
  let next = url;
  while (next) {
    const response = await api(next);
    items.push(...(await response.json()));
    next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  }
  return items;
}

async function loadStats({ login, list }) {
  const query = `query($login: String!) {
    user(login: $login) {
      createdAt
      contributionsCollection { contributionCalendar { totalContributions } }
    }
  }`;
  const body = await (
    await api("/graphql", { method: "POST", body: JSON.stringify({ query, variables: { login } }) })
  ).json();
  if (body.errors) {
    throw new Error(`GraphQL error: ${JSON.stringify(body.errors)}`);
  }

  const repos = (await paginate(`/users/${login}/repos?type=owner&per_page=100`)).filter((repo) => !repo.private);
  const downloads = new Map();
  for (const repo of repos) {
    const releases = (await paginate(`/repos/${login}/${repo.name}/releases?per_page=100`)).filter((r) => !r.draft);
    downloads.set(
      repo.name,
      releases.flatMap((release) => release.assets).reduce((sum, asset) => sum + asset.download_count, 0),
    );
  }

  const projects = list.projects.map((project) => {
    if (!project.repo) {
      return { ...project, stars: 0, downloads: 0 };
    }
    const repo = repos.find((r) => r.name === project.repo);
    if (!repo) {
      throw new Error(`${project.repo} is not a public repository of ${login}`);
    }
    return { ...project, stars: repo.stargazers_count, downloads: downloads.get(repo.name) };
  });

  return {
    createdAt: new Date(body.data.user.createdAt),
    contributions: body.data.user.contributionsCollection.contributionCalendar.totalContributions,
    repos: repos.length,
    stars: repos.reduce((sum, repo) => sum + repo.stargazers_count, 0),
    downloads: [...downloads.values()].reduce((sum, count) => sum + count, 0),
    projects,
  };
}

function uptime(since, now = new Date()) {
  let months = (now.getUTCFullYear() - since.getUTCFullYear()) * 12 + now.getUTCMonth() - since.getUTCMonth();
  if (now.getUTCDate() < since.getUTCDate()) {
    months -= 1;
  }
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts = [];
  if (years > 0) parts.push(`${years} year${years === 1 ? "" : "s"}`);
  if (rest > 0 || years === 0) parts.push(`${rest} month${rest === 1 ? "" : "s"}`);
  return parts.join(", ");
}

// ---------------------------------------------------------------------------
// Text

function escape(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function formatNumber(value) {
  return value.toLocaleString("en-US");
}

function width(segments) {
  return segments.reduce((sum, segment) => sum + segment.text.length, 0);
}

// "{role|text}" marks a coloured span; "b" is bold foreground, other roles are colour keys.
function parseMarkup(line) {
  const segments = [];
  let last = 0;
  for (const match of line.matchAll(/\{(\w+)\|([^}]*)\}/g)) {
    if (match.index > last) {
      segments.push({ text: line.slice(last, match.index), fill: C.fg });
    }
    const [, role, text] = match;
    if (role === "b") {
      segments.push({ text, fill: C.fg, bold: true });
    } else if (C[role]) {
      segments.push({ text, fill: C[role], bold: role === "name" || role === "num" });
    } else {
      throw new Error(`Unknown colour role "${role}" in: ${line}`);
    }
    last = match.index + match[0].length;
  }
  if (last < line.length) {
    segments.push({ text: line.slice(last), fill: C.fg });
  }
  return segments.map((segment) => (segment.text === "●" ? { ...segment, className: "pulse" } : segment));
}

// Monospace text positioned by column. SVG collapses runs of spaces, so every run of
// single-spaced words gets its own x position.
function tspans(segments, colX, startColumn = 0) {
  let column = startColumn;
  const spans = [];
  for (const { text, fill, bold, className } of segments) {
    for (const word of text.matchAll(/[^ ]+(?: [^ ]+)*/g)) {
      const classes = [bold ? "b" : "", className ?? ""].filter(Boolean).join(" ");
      spans.push(
        `<tspan x="${colX(column + word.index).toFixed(2)}" fill="${fill}"${classes ? ` class="${classes}"` : ""}>${escape(word[0])}</tspan>`,
      );
    }
    column += text.length;
  }
  return spans.join("");
}

// ---------------------------------------------------------------------------
// Layout. Every drawn item keeps its vertical range so slices can pick what they show.

function buildTerminal(config, stats) {
  const items = [];
  let time = 0.3;
  const add = (y0, y1, svg, delay = null) => items.push({ y0, y1, svg, delay });

  const promptSegments = [
    { text: config.prompt, fill: C.ok },
    { text: " ~", fill: C.name },
    { text: "> ", fill: C.fg },
  ];

  function pane(x, y, paneWidth) {
    const columns = Math.floor((paneWidth - 2 * PAD_X) / CELL);
    const colX = (column) => x + PAD_X + column * CELL;
    let row = 0;
    const rowTop = (index) => y + PAD_TOP + index * LINE_HEIGHT;
    return {
      columns,
      colX,
      rowTop,
      get row() {
        return row;
      },
      height: () => PAD_TOP + row * LINE_HEIGHT + PAD_BOTTOM,
      command(command) {
        const top = rowTop(row);
        const step = Math.min(0.05, 1.1 / command.length);
        const start = width(promptSegments);
        const chars = [...command]
          .map((char, index) =>
            char === " "
              ? ""
              : `<tspan x="${colX(start + index).toFixed(2)}" fill="${C.fg}" class="show" style="animation-delay:${(time + 0.2 + index * step).toFixed(2)}s">${escape(char)}</tspan>`,
          )
          .join("");
        add(top, top + LINE_HEIGHT, `<text y="${top + BASELINE}">${tspans(promptSegments, colX)}${chars}</text>`, time);
        time += 0.2 + command.length * step + 0.25;
        row += 1;
      },
      line(segments, { extra = () => "", startColumn = 0 } = {}) {
        if (startColumn + width(segments) > columns) {
          throw new Error(`Line does not fit in ${columns} columns: ${segments.map((s) => s.text).join("")}`);
        }
        const top = rowTop(row);
        const baseline = top + BASELINE;
        const text = segments.length ? `<text y="${baseline}">${tspans(segments, colX, startColumn)}</text>` : "";
        add(top, top + LINE_HEIGHT, text + extra(baseline, top), time);
        time += 0.03;
        row += 1;
        return { top, bottom: top + LINE_HEIGHT };
      },
      cursor() {
        const top = rowTop(row);
        const baseline = top + BASELINE;
        add(
          top,
          top + LINE_HEIGHT,
          `<text y="${baseline}">${tspans(promptSegments, colX)}</text>` +
            `<rect class="cursor" x="${colX(width(promptSegments)).toFixed(2)}" y="${baseline - 13}" width="${CELL.toFixed(2)}" height="17" fill="${C.fg}"/>`,
          time,
        );
        row += 1;
      },
      blank() {
        row += 1;
      },
    };
  }

  const splitter = (x, y, w, h) => add(y, y + h, `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${C.splitter}"/>`);

  // Top pane: fastfetch with the avatar drawn as half-block pixels.
  let y = TITLE_HEIGHT;
  const top = pane(0, y, WIDTH);
  top.command("fastfetch");
  renderFastfetch(top, config, stats);
  y += top.height();
  splitter(0, y, WIDTH, SPLITTER);
  y += SPLITTER;

  // Middle: two panes side by side.
  const leftWidth = Math.round(2 * PAD_X + config.layout.leftColumns * CELL);
  const panes = {
    left: pane(0, y, leftWidth),
    right: pane(leftWidth + SPLITTER, y, WIDTH - leftWidth - SPLITTER),
  };
  for (const block of config.blocks) {
    const target = panes[block.pane];
    if (!target) {
      throw new Error(`Unknown pane "${block.pane}"`);
    }
    target.command(block.command);
    for (const line of block.lines) {
      if (line) {
        target.line(parseMarkup(line));
      } else {
        target.blank();
      }
    }
  }
  const middleHeight = Math.max(panes.left.height(), panes.right.height());
  splitter(leftWidth, y, SPLITTER, middleHeight);
  y += middleHeight;
  splitter(0, y, WIDTH, SPLITTER);
  y += SPLITTER;

  // Bottom pane: the project list. Each row becomes its own slice and link.
  const bottom = pane(0, y, WIDTH);
  bottom.command(config.list.command);
  bottom.line([{ text: "Installed packages", fill: C.key }]);
  const slices = [{ file: "terminal-top.svg", y0: 0, y1: bottom.rowTop(bottom.row), label: config.alt }];
  const summaryColumn = Math.max(...stats.projects.map((p) => p.slug.length + p.arch.length + 1)) + 2;
  for (const project of stats.projects) {
    const { top: rowY0, bottom: rowY1 } = renderPackage(bottom, project, summaryColumn);
    slices.push({ file: `terminal-pkg-${project.slug}.svg`, y0: rowY0, y1: rowY1, label: `${project.slug}: ${project.summary}` });
  }
  const listEnd = bottom.rowTop(bottom.row);
  bottom.blank();
  bottom.cursor();
  const height = y + bottom.height();
  slices.push({ file: "terminal-end.svg", y0: listEnd, y1: height, label: "" });

  return { items, slices, height, title: config.windowTitle };
}

function renderFastfetch(top, config, stats) {
  const { columns: logoColumns } = config.fastfetch.logo;
  const infoColumn = logoColumns + 3;
  const values = {
    uptime: uptime(stats.createdAt),
    contributions: formatNumber(stats.contributions),
    repos: formatNumber(stats.repos),
    stars: formatNumber(stats.stars),
    downloads: formatNumber(stats.downloads),
  };
  const [user, host] = config.fastfetch.title;
  const info = [
    [
      { text: user, fill: C.name, bold: true },
      { text: "@", fill: C.fg },
      { text: host, fill: C.name, bold: true },
    ],
    [{ text: "-".repeat(user.length + host.length + 1), fill: C.fg }],
    ...config.fastfetch.fields.map((field) => {
      if (field.length === 0) {
        return [];
      }
      const [key, template] = field;
      const value = template.replace(/\{(\w+)\}/g, (_, name) => {
        if (!(name in values)) {
          throw new Error(`Unknown fastfetch value {${name}}`);
        }
        return values[name];
      });
      return [
        { text: key, fill: C.name, bold: true },
        { text: ": ", fill: C.fg },
        { text: value, fill: C.fg },
      ];
    }),
    [],
    0,
    1,
  ];

  const logoRows = logo.length / 2;
  for (let index = 0; index < Math.max(logoRows, info.length); index += 1) {
    const line = info[index] ?? [];
    top.line(Array.isArray(line) ? line : [], {
      startColumn: infoColumn,
      extra: (baseline, rowY) => {
        let svg = "";
        if (index < logoRows) {
          for (const half of [0, 1]) {
            logo[index * 2 + half].forEach((colour, column) => {
              svg += `<rect x="${top.colX(column).toFixed(2)}" y="${rowY + half * (LINE_HEIGHT / 2)}" width="${(CELL + 0.4).toFixed(2)}" height="${LINE_HEIGHT / 2 + 0.4}" fill="${colour}"/>`;
            });
          }
        }
        if (typeof line === "number") {
          PALETTE[line].forEach((colour, column) => {
            svg += `<rect x="${top.colX(infoColumn + column * 3).toFixed(2)}" y="${rowY}" width="${(CELL * 3).toFixed(2)}" height="${LINE_HEIGHT}" fill="${colour}"/>`;
          });
        }
        return svg;
      },
    });
  }
}

function renderPackage(pane, project, summaryColumn) {
  // Right-hand side: stars, downloads, status and an action button, right-aligned.
  const right = [];
  if (project.stars > 0) right.push({ kind: "star", text: formatNumber(project.stars) });
  if (project.downloads > 0) right.push({ kind: "download", text: formatNumber(project.downloads) });
  if (project.status) right.push({ kind: "dot", text: project.status });
  if (project.action) right.push({ kind: "button", text: project.action });
  const cellWidth = (item) => (item.kind === "button" ? item.text.length + 4 : item.text.length + 2);
  const rightWidth = right.reduce((sum, item) => sum + cellWidth(item), 0) + Math.max(0, right.length - 1) * 3;
  const rightStart = pane.columns - rightWidth;
  if (summaryColumn + project.summary.length + 2 > rightStart) {
    throw new Error(`The summary of ${project.slug} runs into its stats`);
  }

  const segments = [
    { text: project.slug, fill: C.name, bold: true },
    { text: `.${project.arch}`, fill: C.key },
  ];
  const pad = (column) => segments.push({ text: " ".repeat(column - width(segments)), fill: C.fg });
  pad(summaryColumn);
  segments.push({ text: project.summary, fill: C.key });

  const drawings = [];
  let column = rightStart;
  for (const item of right) {
    const at = column;
    if (item.kind === "button") {
      pad(at + 3);
      segments.push({ text: item.text, fill: C.ok, bold: true });
      drawings.push((baseline) => buttonShape(pane, at, item.text.length + 4, baseline));
    } else {
      pad(at + 2);
      segments.push({ text: item.text, fill: C.fg });
      const draw = { star: starIcon, download: downloadIcon, dot: dotIcon }[item.kind];
      drawings.push((baseline) => draw(pane.colX(at) + CELL / 2, baseline));
    }
    column += cellWidth(item) + 3;
  }

  return pane.line(segments, {
    extra: (baseline) => {
      const underline = `<line x1="${pane.colX(0).toFixed(2)}" y1="${baseline + 3.5}" x2="${pane.colX(project.slug.length).toFixed(2)}" y2="${baseline + 3.5}" stroke="${C.name}" stroke-opacity="0.55" stroke-dasharray="2 2"/>`;
      return underline + drawings.map((draw) => draw(baseline)).join("");
    },
  });
}

function starIcon(cx, baseline) {
  const size = 14;
  const cy = baseline - 5.4;
  const points = [];
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? size / 2 : size / 4.6;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    points.push(`${(cx + radius * Math.cos(angle)).toFixed(2)},${(cy + radius * Math.sin(angle)).toFixed(2)}`);
  }
  return `<polygon points="${points.join(" ")}" fill="${C.num}"/>`;
}

function downloadIcon(cx, baseline) {
  const top = baseline - 12.5;
  return `<path d="M${cx.toFixed(2)} ${top} v8.5 M${(cx - 4).toFixed(2)} ${top + 5} l4 4 l4 -4 M${(cx - 5).toFixed(2)} ${top + 12} h10" stroke="${C.num}" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function dotIcon(cx, baseline) {
  return `<circle cx="${cx.toFixed(2)}" cy="${baseline - 5}" r="4.5" fill="${C.ok}" class="pulse"/>`;
}

function buttonShape(pane, column, columns, baseline) {
  const x = pane.colX(column) - 2;
  const w = columns * CELL + 4;
  const triangleX = pane.colX(column + 1) + 1;
  return (
    `<rect x="${x.toFixed(2)}" y="${baseline - 15}" width="${(w - 4).toFixed(2)}" height="20" rx="4" fill="${C.ok}" fill-opacity="0.14" stroke="${C.ok}"/>` +
    `<path d="M${triangleX.toFixed(2)} ${baseline - 10.5} l7.5 5 l-7.5 5 z" fill="${C.ok}"/>`
  );
}

// ---------------------------------------------------------------------------
// Slices

function renderSlice(terminal, slice) {
  const { y0, y1 } = slice;
  const h = y1 - y0;
  const body = terminal.items
    .filter((item) => item.y1 > y0 && item.y0 < y1)
    .map((item) => (item.delay === null ? item.svg : `<g class="show" style="animation-delay:${item.delay.toFixed(2)}s">${item.svg}</g>`))
    .join("\n    ");
  const label = slice.label ? ` role="img" aria-label="${escape(slice.label)}"` : ` aria-hidden="true"`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${h}" viewBox="0 ${y0} ${WIDTH} ${h}"${label}>
  ${slice.label ? `<title>${escape(slice.label)}</title>` : ""}
  <style>
    @font-face { font-family: "Hack Subset"; font-weight: 400; src: url(data:font/woff2;base64,${fonts.regular}) format("woff2"); }
    @font-face { font-family: "Hack Subset"; font-weight: 700; src: url(data:font/woff2;base64,${fonts.bold}) format("woff2"); }
    text { font-family: "Hack Subset", Hack, "DejaVu Sans Mono", Menlo, Consolas, monospace; font-size: ${FONT_SIZE}px; }
    .title { font-family: "Noto Sans", "Segoe UI", Ubuntu, Cantarell, "Helvetica Neue", Arial, sans-serif; font-size: 13px; }
    .b { font-weight: 700; }
    .show { animation: show 0.01s linear both; }
    .cursor { animation: blink 1.1s steps(1) infinite; }
    .pulse { animation: pulse 2.4s ease-in-out infinite; }
    @keyframes show { from { opacity: 0; } to { opacity: 1; } }
    @keyframes blink { 50% { opacity: 0; } }
    @keyframes pulse { 50% { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .show, .cursor, .pulse { animation: none; } }
  </style>
  <defs><clipPath id="window"><rect width="${WIDTH}" height="${terminal.height}" rx="10"/></clipPath></defs>
  <g clip-path="url(#window)">
    <rect width="${WIDTH}" height="${terminal.height}" fill="${C.bg}"/>
    ${y0 < TITLE_HEIGHT ? titleBar(terminal.title) : ""}
    ${body}
  </g>
  <rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${terminal.height - 1}" rx="10" fill="none" stroke="${C.edge}"/>
</svg>
`;
}

function titleBar(title) {
  const y = TITLE_HEIGHT / 2;
  const right = WIDTH - 22;
  const chevron = (cx, up) =>
    `<path d="M${cx - 5} ${y + (up ? 2.5 : -2.5)} l5 ${up ? -5 : 5} l5 ${up ? 5 : -5}" stroke="${C.fg}" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<rect width="${WIDTH}" height="${TITLE_HEIGHT}" fill="${C.titlebar}"/>
    <line x1="0" y1="${TITLE_HEIGHT - 0.5}" x2="${WIDTH}" y2="${TITLE_HEIGHT - 0.5}" stroke="${C.splitter}"/>
    <rect x="12" y="${y - 8}" width="18" height="16" rx="2.5" fill="#1b1e20" stroke="#7f8c8d"/>
    <path d="M16 ${y - 3} l3.5 3 l-3.5 3 M21 ${y + 4} h5" stroke="${C.ok}" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <text class="title" x="${WIDTH / 2}" y="${y + 4.5}" text-anchor="middle" fill="${C.fg}">${escape(title)}</text>
    ${chevron(right - 64, false)}${chevron(right - 32, true)}
    <circle cx="${right}" cy="${y}" r="9" fill="#da4453"/>
    <path d="M${right - 3.5} ${y - 3.5} l7 7 M${right + 3.5} ${y - 3.5} l-7 7" stroke="${C.fg}" stroke-width="1.5" stroke-linecap="round"/>`;
}
