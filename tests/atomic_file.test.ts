import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs, {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, mock, test } from "node:test";
import {
  readSmallFile,
  replaceFile,
  type SmallFile,
} from "../skills/agentic-team-flow/scripts/atomic_file.ts";
import { tempDir } from "./support.ts";

const REPLACER_SCRIPT = join(import.meta.dirname, "fixtures", "replace_file_loop.ts");
const CAP_BYTES = 4_096;
const MKFIFO_TIMEOUT_MS = 5_000;
const FIFO_READ_LIMIT_MS = 1_000;
const PERMISSION_BITS = 0o777;
const OWNER_ONLY = 0o600;
const NO_ACCESS = 0o000;
const GROUP_WRITABLE = 0o664;
const OWNER_ONLY_UMASK = 0o077;
const CONCURRENT_READS = 1_000;
const PAYLOAD_FILLER_CHARS = 3_000;
const RUNS_AS_ROOT = process.getuid?.() === 0;

function restoreFs(): void {
  mock.restoreAll();
  syncBuiltinESMExports();
}

function refused(code: string): SmallFile {
  return { kind: "refused", code };
}

function fileOf(bytes: number): string {
  const path = join(tempDir(), "file");
  writeFileSync(path, Buffer.alloc(bytes, "a"));
  return path;
}

function payloadFrom(writer: string): string {
  return JSON.stringify({ writer, filler: writer.repeat(PAYLOAD_FILLER_CHARS) });
}

function startReplacing(path: string, payloads: readonly [string, string]): ChildProcess {
  return spawn(process.execPath, [REPLACER_SCRIPT, path, ...payloads], {
    stdio: ["ignore", "pipe", "inherit"],
  });
}

async function firstReplace(replacer: ChildProcess): Promise<void> {
  assert.ok(replacer.stdout !== null);
  const { stdout } = replacer;
  await new Promise<void>((resolve, reject) => {
    stdout.once("data", () => resolve());
    replacer.once("exit", (code, signal) =>
      reject(new Error(`replacer ended before its first replace: ${code ?? signal}`)),
    );
  });
}

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGKILL");
  await once(child, "exit");
}

function readingOf(file: SmallFile, payloads: readonly string[]): string {
  if (file.kind !== "read") return file.kind;
  return payloads.includes(file.bytes.toString("utf8")) ? "whole" : "torn";
}

describe("readSmallFile", () => {
  test("absent file reads as absent", () => {
    const path = join(tempDir(), "missing");

    assert.deepEqual(readSmallFile(path, CAP_BYTES), { kind: "absent" });
  });

  test("small regular file reads whole", () => {
    const path = join(tempDir(), "file");
    writeFileSync(path, "0123456789");

    const file = readSmallFile(path, CAP_BYTES);

    assert.deepEqual(file, { kind: "read", bytes: Buffer.from("0123456789") });
  });

  test("file at the cap reads, one byte over is refused", () => {
    const atCap = readSmallFile(fileOf(CAP_BYTES), CAP_BYTES);
    const overCap = readSmallFile(fileOf(CAP_BYTES + 1), CAP_BYTES);

    assert.deepEqual(atCap, { kind: "read", bytes: Buffer.alloc(CAP_BYTES, "a") });
    assert.deepEqual(overCap, refused("too-large"));
  });

  test("symlink is refused even to a regular file", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "target"), "0123456789");
    symlinkSync(join(dir, "target"), join(dir, "link"));

    assert.deepEqual(readSmallFile(join(dir, "link"), CAP_BYTES), refused("ELOOP"));
  });

  test("fifo is refused without blocking", () => {
    const path = join(tempDir(), "fifo");
    const made = spawnSync("mkfifo", [path], { timeout: MKFIFO_TIMEOUT_MS });
    assert.equal(made.status, 0);
    const startedAt = performance.now();

    const file = readSmallFile(path, CAP_BYTES);

    assert.deepEqual(file, refused("not-regular"));
    assert.ok(performance.now() - startedAt < FIFO_READ_LIMIT_MS);
  });

  test("directory is refused", () => {
    assert.deepEqual(readSmallFile(tempDir(), CAP_BYTES), refused("not-regular"));
  });

  test("unreadable file is refused by code", { skip: RUNS_AS_ROOT }, () => {
    const path = fileOf(10);
    chmodSync(path, NO_ACCESS);

    assert.deepEqual(readSmallFile(path, CAP_BYTES), refused("EACCES"));
  });

  test("cap that is not a positive safe integer is a defect", () => {
    const path = fileOf(10);

    for (const cap of [0, 1.5]) {
      assert.throws(() => readSmallFile(path, cap), RangeError, String(cap));
    }
  });
});

describe("replaceFile", () => {
  test("replace writes mode 0600 and leaves no temp", () => {
    const dir = tempDir();
    const path = join(dir, "file");

    replaceFile(path, "first\n");
    replaceFile(path, "second\n");

    assert.equal(readFileSync(path, "utf8"), "second\n");
    assert.equal(statSync(path).mode & PERMISSION_BITS, OWNER_ONLY);
    assert.deepEqual(readdirSync(dir), ["file"]);
  });

  test("replace swaps a planted symlink instead of following it", () => {
    const dir = tempDir();
    const outside = join(tempDir(), "outside");
    const path = join(dir, "file");
    writeFileSync(outside, "outside\n");
    symlinkSync(outside, path);

    replaceFile(path, "replaced\n");

    const kept = lstatSync(path);
    assert.deepEqual([kept.isSymbolicLink(), kept.isFile()], [false, true]);
    assert.equal(readFileSync(path, "utf8"), "replaced\n");
    assert.equal(readFileSync(outside, "utf8"), "outside\n");
  });

  test("durable replace syncs before it renames", (t) => {
    const path = join(tempDir(), "file");
    const calls: string[] = [];
    const { fsyncSync, renameSync } = fs;
    t.after(restoreFs);
    mock.method(fs, "fsyncSync", (descriptor: number) => {
      calls.push("fsync");
      fsyncSync(descriptor);
    });
    mock.method(fs, "renameSync", (from: string, to: string) => {
      calls.push("rename");
      renameSync(from, to);
    });
    syncBuiltinESMExports();

    replaceFile(path, "plain\n");
    replaceFile(path, "durable\n", { durable: true });

    assert.deepEqual(calls, ["rename", "fsync", "rename"]);
    assert.equal(readFileSync(path, "utf8"), "durable\n");
  });

  test("failed sync leaves the target untouched and no temp", (t) => {
    const dir = tempDir();
    const path = join(dir, "file");
    writeFileSync(path, "kept\n");
    t.after(restoreFs);
    mock.method(fs, "fsyncSync", () => {
      throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" });
    });
    syncBuiltinESMExports();

    assert.throws(() => replaceFile(path, "lost\n", { durable: true }), { code: "EIO" });

    assert.equal(readFileSync(path, "utf8"), "kept\n");
    assert.deepEqual(readdirSync(dir), ["file"]);
  });

  test("mode is kept whatever the umask", (t) => {
    const path = join(tempDir(), "file");
    const umask = process.umask(OWNER_ONLY_UMASK);
    t.after(() => process.umask(umask));

    replaceFile(path, "shared\n", { mode: GROUP_WRITABLE });

    assert.equal(statSync(path).mode & PERMISSION_BITS, GROUP_WRITABLE);
  });

  test("readers never see a torn file", async () => {
    const path = join(tempDir(), "file");
    const payloads = [payloadFrom("a"), payloadFrom("b")] as const;
    const replacer = startReplacing(path, payloads);
    try {
      await firstReplace(replacer);

      const readings = Array.from({ length: CONCURRENT_READS }, () =>
        readingOf(readSmallFile(path, CAP_BYTES), payloads),
      );

      assert.deepEqual([...new Set(readings)], ["whole"]);
    } finally {
      await kill(replacer);
    }
  });
});
