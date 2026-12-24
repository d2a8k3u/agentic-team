import { join } from "node:path";
import { replaceFile } from "./atomic_file.ts";
import { isSystemError } from "./paths.ts";
import {
  renderUsage,
  statusLineText,
  USAGE_FILE,
  type UsageRecord,
  usageFromStatusLine,
} from "./usage_core.ts";

const STATUS_LINE_INPUT_MAX_BYTES = 1_048_576;
const MS_PER_SECOND = 1_000;

export async function runStatusLine(dataDir: string): Promise<void> {
  const input = await readCapped(process.stdin, STATUS_LINE_INPUT_MAX_BYTES);
  const record = usageIn(input, Math.floor(Date.now() / MS_PER_SECOND));
  const failureCode = record === null ? null : saveFailure(join(dataDir, USAGE_FILE), record);
  const line = failureCode === null ? statusLineText(record) : `usage not saved: ${failureCode}`;
  process.stdout.write(`${line}\n`);
}

async function readCapped(chunks: AsyncIterable<Buffer>, maxBytes: number): Promise<string | null> {
  const kept: Buffer[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.length;
    if (length > maxBytes) return null;
    kept.push(chunk);
  }
  return Buffer.concat(kept).toString("utf8");
}

function usageIn(input: string | null, nowSeconds: number): UsageRecord | null {
  if (input === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return usageFromStatusLine(parsed, nowSeconds);
}

function saveFailure(usageFile: string, record: UsageRecord): string | null {
  try {
    replaceFile(usageFile, renderUsage(record));
    return null;
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    return error.code;
  }
}
