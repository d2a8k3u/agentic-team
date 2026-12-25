import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

const WATCHED_CALLS = [
  "writeFileSync",
  "fsyncSync",
  "renameSync",
  "linkSync",
  "unlinkSync",
] as const;
const STDERR_FD = 2;
const waitCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

function dieHere(): never {
  process.kill(process.pid, "SIGKILL");
  Atomics.wait(waitCell, 0, 0);
  throw new Error("process survived its own SIGKILL");
}

const [wanted = "", nth = ""] = (process.env.KILL_AT ?? "").split(":");
const spies = WATCHED_CALLS.map((name) => [name, mock.method(fs, name).mock] as const);
for (const [name, spy] of spies) {
  if (name === wanted) spy.mockImplementationOnce(dieHere, Number(nth) - 1);
}
syncBuiltinESMExports();
process.on("exit", () => {
  const counts = Object.fromEntries(spies.map(([name, spy]) => [name, spy.callCount()]));
  fs.writeSync(STDERR_FD, `fs calls ${JSON.stringify(counts)}\n`);
});
