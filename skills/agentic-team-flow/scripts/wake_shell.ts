import { realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readSmallFile } from "./atomic_file.ts";
import { AGENT_DOCS } from "./book_core.ts";
import { flowMarkers } from "./marker_shell.ts";
import { parseUsage, USAGE_FILE, USAGE_MAX_BYTES, type UsageRecord } from "./usage_core.ts";
import { NOTHING_REMEMBERED, WAKE_POLL_MS, type WakeFacts, wakePoll } from "./wake_core.ts";

const MS_PER_SECOND = 1_000;

type Sighting = Pick<WakeFacts, "flows" | "failureCodes" | "usage">;

function usageIn(dataArg: string | undefined): UsageRecord | null {
  if (dataArg === undefined || !isAbsolute(dataArg)) return null;
  const file = readSmallFile(join(dataArg, USAGE_FILE), USAGE_MAX_BYTES);
  return file.kind === "read" ? parseUsage(file.bytes.toString("utf8")) : null;
}

export function readWakeFacts(root: string, dataArg: string | undefined): Sighting {
  const { flows, failureCodes } = flowMarkers(join(root, AGENT_DOCS));
  return { flows, failureCodes, usage: usageIn(dataArg) };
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
