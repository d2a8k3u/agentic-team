import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { metricLines } from "../skills/agentic-team-flow/scripts/metrics_core.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const CHANGELOG = "CHANGELOG.md";
const INSTALL_GUIDE = "docs/install.md";
const FLOW_GUIDE = "docs/flow.md";
const README = "README.md";
const MANIFEST = ".claude-plugin/plugin.json";
const AGENTS_DIR = "agents";
const BREAKING_RELEASE_HEADING = /^## 1\.0\.0 \(\d{4}-\d{2}-\d{2}\)$/m;
const RELEASE_HEADING = /^## (\S+)/m;
const FENCED_BLOCK = /^[ \t]*```[\s\S]*?^[ \t]*```/gm;
const HEADING = /^#{1,6} (.+)$/gm;
const LINK_TARGET = /\]\(([^)\s]+)\)/g;
const EXTERNAL_LINK = /^[a-z]+:/;
const NOT_IN_ANCHOR = /[^\p{L}\p{N} _-]/gu;

function read(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

function sectionOf(path: string, heading: string): string {
  const level = heading.indexOf(" ");
  const [, after] = `\n${read(path)}`.split(`\n${heading}\n`);
  assert.ok(after !== undefined, `${path} has no '${heading}'`);
  return after.split(new RegExp(`^#{1,${level}} `, "m"))[0] ?? "";
}

function assertMentions(text: string, phrases: readonly string[]): void {
  assert.deepEqual(
    phrases.filter((phrase) => !text.includes(phrase)),
    [],
  );
}

function prose(path: string): string {
  return read(path).replace(FENCED_BLOCK, "");
}

function anchorsOf(path: string): ReadonlySet<string> {
  return new Set(
    [...prose(path).matchAll(HEADING)].map(([, title = ""]) =>
      title.toLowerCase().replace(NOT_IN_ANCHOR, "").replaceAll(" ", "-"),
    ),
  );
}

function brokenLinks(source: string): string[] {
  return [...prose(source).matchAll(LINK_TARGET)]
    .map(([, target = ""]) => target)
    .filter((target) => !EXTERNAL_LINK.test(target))
    .filter((target) => {
      const [file = "", anchor] = target.split("#");
      const path = file === "" ? source : join(dirname(source), file);
      if (!existsSync(resolve(REPO_ROOT, path))) return true;
      return anchor !== undefined && !anchorsOf(path).has(anchor);
    })
    .map((target) => `${source}: ${target}`);
}

test("changelog names what 1.0.0 breaks", () => {
  const [heading = ""] = BREAKING_RELEASE_HEADING.exec(read(CHANGELOG)) ?? [];

  assertMentions(sectionOf(CHANGELOG, heading), [
    "Breaking",
    "Node 22.18",
    "Python 3.11",
    "finish every flow you started on 0.4.0",
    "2.1.352",
    "Restart",
    "Only Claude Code sets delete commands aside",
    "runs a flow in stages",
    "wakes it after a usage limit",
    "has the status line",
    "runs the retro",
    "untested on Codex and OpenCode",
  ]);
});

test("install guide names the requirements and what Codex and OpenCode lack", () => {
  assertMentions(sectionOf(INSTALL_GUIDE, "## Requirements"), [
    "Node 22.18",
    "Claude Code 2.1.352",
  ]);
  assertMentions(sectionOf(INSTALL_GUIDE, "## Claude Code"), ["Restart Claude Code after"]);
  assertMentions(sectionOf(INSTALL_GUIDE, "## Differences on Codex and OpenCode"), [
    "no delete command is [set aside]",
    "No [retro]",
    "no status line, stage runs or wake after a usage limit",
    "Steering, pause and questions during a run are untested",
  ]);
});

test("manifest version is the newest changelog version", () => {
  const manifest = JSON.parse(read(MANIFEST)) as { readonly version: string };

  assert.equal(manifest.version, RELEASE_HEADING.exec(read(CHANGELOG))?.[1]);
});

test("install guide explains the usage lines", () => {
  const statusLine = sectionOf(INSTALL_GUIDE, "### Show usage in the status line");

  assertMentions(statusLine, ["usage: off", "usage not saved", "statusline.mjs"]);
  assert.match(statusLine, /removes `statusline\.mjs`/);
  assert.match(statusLine, /remove the `statusLine` setting yourself/);
});

test("flow guide lists the guard holes", () => {
  const section = sectionOf(FLOW_GUIDE, "### Commands set aside until the handover");
  const [, afterIntro = ""] = section.split("it does not catch:\n\n");
  const [holes = ""] = afterIntro.split("\n\n");

  assertMentions(holes, ["`/clear`", "above the project", "`retro`"]);
});

test("flow guide describes metrics, retro and sealed books", () => {
  const labels = metricLines([], { kind: "unreadable", reason: "none" }).map(
    (line) => `\`${line.split(":")[0]}\``,
  );

  assertMentions(read(FLOW_GUIDE), [
    ...labels,
    "retro/",
    "book-M<k>.md",
    "restarts.json",
    "`retro missing`",
    "`retro skipped: needs Claude Code`",
  ]);
});

test("readme counts the agents", () => {
  const agents = readdirSync(join(REPO_ROOT, AGENTS_DIR)).filter((name) => name.endsWith(".md"));
  const stated = /A team of (\d+) specialist agents/.exec(read(README))?.[1];

  assert.equal(Number(stated), agents.length);
});

test("every relative link and anchor in the release documents resolves", () => {
  assert.deepEqual([CHANGELOG, INSTALL_GUIDE, FLOW_GUIDE, README].flatMap(brokenLinks), []);
});
