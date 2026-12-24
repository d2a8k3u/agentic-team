import { readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readSmallFile } from "./atomic_file.ts";
import { AGENT_DOCS } from "./book_core.ts";
import { isSystemError } from "./paths.ts";
import { MARKER_MAX_BYTES, parseMarker } from "./tick_core.ts";
import { parseUsage, USAGE_FILE, USAGE_MAX_BYTES, type UsageRecord } from "./usage_core.ts";
import {
  FLOW_DIR_PATTERN,
  NOTHING_REMEMBERED,
  WAKE_POLL_MS,
  type WakeFacts,
  wakePoll,
} from "./wake_core.ts";

const MARKER_FILE = "flow-active";
const ABSENT_CODE = "ENOENT";
const MS_PER_SECOND = 1_000;

type Sighting = Pick<WakeFacts, "flows" | "failures" | "usage">;

type MarkerSighting = Pick<WakeFacts, "flows" | "failures">;

const NO_MARKER: MarkerSighting = { flows: [], failures: [] };

function markerIn(docsDir: string, dir: string): MarkerSighting {
  const file = readSmallFile(join(docsDir, dir, MARKER_FILE), MARKER_MAX_BYTES);
  if (file.kind === "absent") return NO_MARKER;
  if (file.kind === "refused") return { flows: [], failures: [{ dir, code: file.code }] };
  const marker = parseMarker(file.bytes.toString("utf8"));
  return marker === null ? NO_MARKER : { flows: [{ marker, flowDir: dir }], failures: [] };
}

function markersIn(docsDir: string): MarkerSighting {
  let names: readonly string[];
  try {
    names = readdirSync(docsDir);
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    if (error.code === ABSENT_CODE) return NO_MARKER;
    return { flows: [], failures: [{ dir: AGENT_DOCS, code: error.code }] };
  }
  const flowDirs = names.filter((name) => FLOW_DIR_PATTERN.test(name)).sort();
  const sightings = flowDirs.map((dir) => markerIn(docsDir, dir));
  return {
    flows: sightings.flatMap(({ flows }) => flows),
    failures: sightings.flatMap(({ failures }) => failures),
  };
}

function usageIn(dataArg: string | undefined): UsageRecord | null {
  if (dataArg === undefined || !isAbsolute(dataArg)) return null;
  const file = readSmallFile(join(dataArg, USAGE_FILE), USAGE_MAX_BYTES);
  return file.kind === "read" ? parseUsage(file.bytes.toString("utf8")) : null;
}

export function readWakeFacts(root: string, dataArg: string | undefined): Sighting {
  return { ...markersIn(join(root, AGENT_DOCS)), usage: usageIn(dataArg) };
}

export async function watch(cwd: string, dataArg: string | undefined): Promise<never> {
  const root = realpathSync.native(cwd);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let memory = NOTHING_REMEMBERED;
  for (;;) {
    const nowSeconds = Math.floor(Date.now() / MS_PER_SECOND);
    const poll = wakePoll(memory, { ...readWakeFacts(root, dataArg), root, nowSeconds, zone });
    memory = poll.memory;
    if (poll.lines.length > 0) process.stdout.write(poll.lines.map((line) => `${line}\n`).join(""));
    await sleep(WAKE_POLL_MS);
  }
}
