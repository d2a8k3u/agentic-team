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

const MS_PER_SECOND = 1_000;

export function runStatusLine(dataDir: string, statusLineInput: unknown): void {
  const record = usageFromStatusLine(statusLineInput, Math.floor(Date.now() / MS_PER_SECOND));
  const failureCode = record === null ? null : saveFailure(join(dataDir, USAGE_FILE), record);
  const line = failureCode === null ? statusLineText(record) : `usage not saved: ${failureCode}`;
  process.stdout.write(`${line}\n`);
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
