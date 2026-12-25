import { appendFileSync, writeSync } from "node:fs";
import { withBookLock } from "../../skills/agentic-team-flow/scripts/book_lock.ts";

const STDOUT_FD = 1;
const PAUSE_BETWEEN_LINE_HALVES_MS = 5;
const pauseCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

function pause(ms: number): void {
  Atomics.wait(pauseCell, 0, 0, ms);
}

function appendInTwoWrites(bookPath: string, line: string): void {
  const half = Math.ceil(line.length / 2);
  appendFileSync(bookPath, line.slice(0, half));
  pause(PAUSE_BETWEEN_LINE_HALVES_MS);
  appendFileSync(bookPath, `${line.slice(half)}\n`);
}

const [bookPath, holdMs, line] = process.argv.slice(2);
if (bookPath === undefined || holdMs === undefined) {
  throw new Error("usage: hold_book_lock.ts BOOK HOLD_MS [LINE]");
}

withBookLock(bookPath, () => {
  writeSync(STDOUT_FD, "held\n");
  if (line !== undefined) appendInTwoWrites(bookPath, line);
  pause(Number(holdMs));
});
