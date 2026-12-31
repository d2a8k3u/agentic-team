import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFERRED_FORMS,
  type DeferredForm,
  flowAgentRole,
  RETRO_AGENT,
  RETRO_REASON,
  type Ruling,
  reasonFor,
  retroMayRun,
  rulingOf,
} from "../skills/agentic-team-flow/scripts/guard_core.ts";

type RulingCase = readonly [command: string, ruling: Ruling];

const NONE: Ruling = { kind: "none" };
const PUSH: Ruling = { kind: "push" };
const SPLIT_PUSH: Ruling = { kind: "split", beside: "push" };
const SPLIT_OTHER: Ruling = { kind: "split", beside: "other" };
const MESSAGE_HEREDOC = "$(cat <<'EOF'\ndon't rm -rf build\ngit push later\nEOF\n)";
const NOTHING_RAN = "agentic-team: nothing in this call ran. ";
const REASON_CHAR_LIMIT = 400;
const MEBIBYTE = 1024 * 1024;
const MICROSECONDS_PER_MS = 1000;
const TIMED_RUNS = 3;
const TIME_LIMIT_MS = 1000;
const TIMER_FLOOR_MS = 5;
const DOUBLING_RATIO_LIMIT = 4;
const NESTED_INLINE_SHELLS = 28;
const RETRO_SCRIPTS = "/plugin/skills/agentic-team-flow/scripts";

const SPELLINGS: readonly (readonly [form: DeferredForm, command: string])[] = [
  ["rm-recursive", "rm -r x"],
  ["rm-recursive", "rm -R x"],
  ["rm-recursive", "rm -fr x"],
  ["rm-recursive", "rm --recursive x"],
  ["find-delete", "find . -name x -delete"],
  ["find-delete", "find . -exec rm {} +"],
  ["git-clean-force", "git clean -f"],
  ["git-clean-force", "git clean -df"],
  ["git-clean-force", "git clean --force"],
  ["git-clean-force", "git -C p clean -f"],
  ["git-clean-force", "git clean -fdx -enode_modules"],
  ["git-clean-force", "git clean -fdxenode_modules"],
  ["git-clean-force", "git clean -f -e -n"],
  ["git-clean-force", "git clean -f --exclude -n"],
  ["git-branch-delete-force", "git branch -D x"],
  ["git-branch-delete-force", "git branch -d -f x"],
  ["git-branch-delete-force", "git branch --delete --force x"],
  ["git-worktree-remove-force", "git worktree remove --force x"],
  ["git-worktree-remove-force", "git worktree remove -f x"],
];

const WRAPPINGS: readonly ((command: string) => string)[] = [
  (command) => command,
  (command) => `cd x && ${command}`,
  (command) => `ls; ${command}`,
  (command) => `echo y | ${command}`,
  (command) => `test -d x || ${command}`,
  (command) => `ls\n${command}`,
  (command) => `bash -c "${command}"`,
  (command) => `sh -lc '${command}'`,
  (command) => `bash -euo pipefail -c "${command}"`,
  (command) => `bash +e -c "${command}"`,
  (command) => `sudo ${command}`,
  (command) => `sudo -u u ${command}`,
  (command) => `sudo -nu u ${command}`,
  (command) => `sudo --close-from 3 ${command}`,
  (command) => `env A=1 ${command}`,
  (command) => `env -iu A ${command}`,
  (command) => `env -ia n ${command}`,
  (command) => `env --argv0 n ${command}`,
  (command) => `env --env0-from f ${command}`,
  (command) => `timeout 5 ${command}`,
  (command) => `timeout -k 1 5 ${command}`,
  (command) => `timeout -vk 1 5 ${command}`,
  (command) => `nohup ${command}`,
  (command) => `rtk ${command}`,
  (command) => `rtk proxy ${command}`,
  (command) => `rtk -v proxy ${command}`,
  (command) => `xargs ${command}`,
  (command) => `xargs -rn 1 ${command}`,
  (command) => `xargs -0I {} ${command}`,
  (command) => `xargs -Is ${command}`,
  (command) => `xargs -iI ${command}`,
  (command) => `xargs --max-lines ${command}`,
  (command) => `xargs --process-slot-var V ${command}`,
  (command) => `/usr/bin/${command}`,
];

function defer(form: DeferredForm): Ruling {
  return { kind: "defer", form };
}

function assertRulings(cases: readonly RulingCase[]): void {
  assert.deepEqual(
    cases.map(([command]) => [command, rulingOf(command)]),
    cases.map(([command, ruling]) => [command, ruling]),
  );
}

function fastestCpuMs(run: () => void): number {
  const durations = Array.from({ length: TIMED_RUNS }, () => {
    const startedAt = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(startedAt);
    return (user + system) / MICROSECONDS_PER_MS;
  });
  return Math.min(...durations);
}

test("every form behind every wrapper is denied", () => {
  assert.deepEqual([...new Set(SPELLINGS.map(([form]) => form))], [...DEFERRED_FORMS]);
  assertRulings(
    SPELLINGS.flatMap(([form, command]) =>
      WRAPPINGS.map((wrap): RulingCase => [wrap(command), defer(form)]),
    ),
  );
});

test("text and harmless forms pass", () => {
  assertRulings([
    ['grep "rm -rf" docs', NONE],
    ['git commit -m "drop rm -rf"', NONE],
    [`git commit -m "${MESSAGE_HEREDOC}"`, NONE],
    ["rm file", NONE],
    ["rm -- -r", NONE],
    ["git branch -d x", NONE],
    ["git clean -n", NONE],
    ["git clean -nf", NONE],
    ["git clean -f --dry-run", NONE],
    ["git clean -fnenode_modules", NONE],
    ["git clean -f -e node_modules -n", NONE],
    ["git worktree remove x", NONE],
    ["git worktree prune --force", NONE],
    ["git reset --hard", NONE],
    ["git checkout -- f", NONE],
    ["git restore f", NONE],
    ["git stash drop", NONE],
    ["find . -name x -exec grep rm {} +", NONE],
    ['bash rm.sh -c "git push"', NONE],
  ]);
});

test("replayable calls defer", () => {
  assertRulings([
    ["cd x && rm -rf y", defer("rm-recursive")],
    ["find . -name d | xargs rm -rf", defer("rm-recursive")],
    ["rm -rf x 2>/dev/null || true", defer("rm-recursive")],
    ["[ -d x ] && rm -rf x", defer("rm-recursive")],
    ["find . -exec rm -rf {} +", defer("find-delete")],
    ["find . -executable -delete", defer("find-delete")],
    ["find . -name x | xargs rm -rf", defer("rm-recursive")],
    ['echo "$(rm -rf x)"', defer("rm-recursive")],
    ["git branch -D x && git clean -fd", defer("git-branch-delete-force")],
  ]);
});

test("calls with other work split", () => {
  assertRulings([
    ["git reset --hard HEAD~1 && rm -rf dist", SPLIT_OTHER],
    ["git reset --hard | xargs rm -rf", SPLIT_OTHER],
    ["rm -rf dist && npm run build", SPLIT_OTHER],
    ["rm -rf $(git rev-parse --show-toplevel)/d", SPLIT_OTHER],
    ["echo a > f; rm -rf x", SPLIT_OTHER],
    ["> f; rm -rf x", SPLIT_OTHER],
    ['bash -c "echo a > f; rm -rf x"', SPLIT_OTHER],
    ["for d in a b; do rm -rf $d; done", SPLIT_OTHER],
    ["find . -exec rm -rf {} + -exec git reset --hard ';'", SPLIT_OTHER],
    ["find . -delete -exec git commit -am x ';'", SPLIT_OTHER],
    ["find . -delete -fprint f", SPLIT_OTHER],
    ["find . -delete -execdir touch {} ';'", SPLIT_OTHER],
    ["find . -fls f; rm -rf x", SPLIT_OTHER],
    ["bash build.sh && rm -rf x", SPLIT_OTHER],
    ["find . -exec sh -c 'rm -rf \"$1\"' _ {} ';'", SPLIT_OTHER],
    ["find . -exec git clean -fd ';'", SPLIT_OTHER],
    ["find . -delete -exec grep x {} +", SPLIT_OTHER],
    [`rm -rf x ${"$(".repeat(9)}ls${")".repeat(9)}`, SPLIT_OTHER],
  ]);
});

test("push is never deferred", () => {
  assertRulings([
    ["git push", PUSH],
    ["git -C p push -f", PUSH],
    ["git -c k=v --no-pager --git-dir=g --work-tree w push", PUSH],
    ["git --config-env k=E push", PUSH],
    ["git --namespace n push", PUSH],
    ["git --attr-source HEAD push", PUSH],
    ["sudo git push", PUSH],
    ["sudo -nu root git push", PUSH],
    ["rtk -v proxy git push", PUSH],
    ['bash -c "git push"', PUSH],
    ["find . -exec git push ';'", PUSH],
    ["cat <<EOF\n$(git push)\nEOF", PUSH],
    ["rm -rf x && git push", SPLIT_PUSH],
    ["cat <<EOF\n`git push`\nEOF\nrm -rf x", SPLIT_PUSH],
    ['echo "git push"', NONE],
  ]);
});

test("reasons are exact", () => {
  const cases: readonly (readonly [Exclude<Ruling, typeof NONE>, boolean, string])[] = [
    [
      { kind: "defer", form: "rm-recursive" },
      true,
      "Deferred to the handover gate. Continue. Do not reach the same result another way. Task impossible without it → Q to user",
    ],
    [{ kind: "defer", form: "find-delete" }, false, "Not recorded: raise Q to user"],
    [{ kind: "push" }, false, "git push is never deferred: raise Q to user"],
    [
      { kind: "split", beside: "push" },
      false,
      "Not recorded: call holds git push and a deferred command, split it",
    ],
    [
      { kind: "split", beside: "other" },
      false,
      "Not recorded: run the other commands without the delete; send the delete alone, with literal paths, to defer it",
    ],
    [
      { kind: "split", beside: "other" },
      true,
      "Not recorded: run the other commands without the delete; send the delete alone, with literal paths, to defer it",
    ],
  ];

  const reasons = cases.map(([ruling, recorded]) => reasonFor(ruling, recorded));

  assert.deepEqual(
    reasons,
    cases.map(([, , text]) => `${NOTHING_RAN}${text}`),
  );
  assert.deepEqual(
    reasons.filter((reason) => reason.length > REASON_CHAR_LIMIT),
    [],
  );
});

test("flow agent role", () => {
  const roles: ReadonlySet<string> = new Set(["engineer", "qa-verifier"]);
  const cases: readonly (readonly [unknown, unknown, string | null])[] = [
    ["a1", "agentic-team:engineer", "engineer"],
    ["a1", "agentic-team:qa-verifier", "qa-verifier"],
    [undefined, "agentic-team:engineer", null],
    ["", "agentic-team:engineer", null],
    ["a1", "engineer", null],
    ["a1", "other:engineer", null],
    ["a1", "agentic-team:flow-reader", null],
    ["a1", "agentic-team:engineer x", null],
    ["a1", "agentic-team:", null],
    ["a1", 7, null],
    [7, "agentic-team:engineer", null],
  ];

  assert.deepEqual(
    cases.map(([agentId, agentType]) => flowAgentRole(agentId, agentType, roles)),
    cases.map(([, , role]) => role),
  );
});

test("inline shells nested in substitutions stay bounded", () => {
  const opening = 'bash -c "$('.repeat(NESTED_INLINE_SHELLS);
  const closing = ')"'.repeat(NESTED_INLINE_SHELLS);

  const startedAt = performance.now();
  const ruling = rulingOf(`${opening}rm -rf x${closing}; rm -rf y`);
  const elapsedMs = performance.now() - startedAt;

  assert.deepEqual(ruling, SPLIT_OTHER);
  assert.equal(elapsedMs < TIME_LIMIT_MS, true, `${elapsedMs} ms`);
});

test("long input stays linear", () => {
  const units = ["a ", '"', "$(", ";rm -rf x", "find -exec ", "cat <<E\n$(\n"];

  const timings = units.map((unit) => {
    const input = (bytes: number) => `rm -r x\n${unit.repeat(Math.floor(bytes / unit.length))}`;
    const [single, double] = [input(MEBIBYTE), input(2 * MEBIBYTE)];
    return {
      unit,
      singleMs: fastestCpuMs(() => rulingOf(single)),
      doubleMs: fastestCpuMs(() => rulingOf(double)),
    };
  });

  assert.deepEqual(
    timings.filter(
      ({ singleMs, doubleMs }) =>
        singleMs >= TIME_LIMIT_MS ||
        doubleMs / Math.max(singleMs, TIMER_FLOOR_MS) >= DOUBLING_RATIO_LIMIT,
    ),
    [],
  );
});

function retroVerdicts(commands: readonly string[], scriptsDir: string): readonly unknown[] {
  return commands.map((command) => [command, retroMayRun(command, scriptsDir)]);
}

function expected(commands: readonly string[], mayRun: boolean): readonly unknown[] {
  return commands.map((command) => [command, mayRun]);
}

test("retro runs only its commands", () => {
  const book = `node ${RETRO_SCRIPTS}/book.ts`;
  const record = `node ${RETRO_SCRIPTS}/retro.ts record /p/.agent-docs/s/book.md WO-9`;
  const candidates = "## Candidate 1: a; rm -rf x && $(id) `id` | cat > f\n- Fix: 'a' → \"b\"";
  const allowed = [
    `${book} check /p/.agent-docs/s/book.md`,
    `${book} check /p/.agent-docs/s/book.md --since 12:0123456789abcdef`,
    `${book} check /p/.agent-docs/s/book.md --start`,
    `${book} next /p/.agent-docs/s/book.md --mark`,
    `${book} show /p/.agent-docs/s/book.md WO-3`,
    `${book} status /p/.agent-docs/s/book.md`,
    `${book} ids /p/.agent-docs/s/book.md`,
    `${book} metrics /p/.agent-docs/s/book.md`,
    `${book}   ids   /p/.agent-docs/s/book.md`,
    `${book} ids /p/.agent-docs/s/book.md\n`,
    `node "${RETRO_SCRIPTS}/book.ts" 'show' "/p/my flow; (1)/book.md" 'WO-3'`,
    record,
    `node '${RETRO_SCRIPTS}/retro.ts' "record" '/p/my flow/book.md' WO-9`,
    `${record} <<'RETRO_EOF'\n${candidates}\nRETRO_EOF`,
    `${record} <<'RETRO_EOF'\n${candidates}\nRETRO_EOF\n`,
    `${record} <<'RETRO_EOF'\n RETRO_EOF\nRETRO_EOF x\nRETRO_EOF`,
    `${record} <<'RETRO_EOF'\nRETRO_EOF`,
  ];
  const ids = `${book} ids /p/book.md`;
  const refused = [
    "",
    "\n",
    "node",
    book,
    `${ids}; rm x`,
    `${ids} ; rm x`,
    `${ids} && git commit -m x`,
    `${ids} || true`,
    `${ids} > f`,
    `${ids} >f`,
    `${ids} < f`,
    `${ids} $(id)`,
    `${ids} "$(id)"`,
    `${ids} \`id\``,
    `${ids} "\`id\`"`,
    `${ids} $HOME`,
    `${ids} "$HOME"`,
    `${ids} | cat`,
    `${ids} &`,
    `${ids} *`,
    `${ids} ~`,
    `${ids} {a,b}`,
    `${ids} # note`,
    `${ids} a\\ b`,
    `${ids} "a\\"b"`,
    `${ids} 'a'b`,
    `${ids} 'a'"b"`,
    `${ids} "a`,
    `${ids} 'a`,
    `${ids} "a\nb"`,
    `${ids} `,
    `${ids}\t`,
    `${ids}\n\n`,
    `${ids}\nrm x`,
    `${ids}\n${ids}`,
    `${book} check /p/book.md --since 1:0123456789abcdef --stop`,
    `${book} check /p/book.md "--stop"`,
    `${book} check /p/book.md '--stop'`,
    `${book} check /p/book.md --st"op"`,
    `${book} check /p/book.md --st\\op`,
    `${book} check /p/book.md --stop=true`,
    `${book} --stop check /p/book.md`,
    `${record} --stop`,
    `${book} add /p/book.md WO --author flow --title x`,
    `${book} directive /p/book.md user x`,
    `${book} --mark next /p/book.md`,
    `${book} "check add" /p/book.md`,
    `node ${RETRO_SCRIPTS}/retro.ts check /p/book.md`,
    `node ${RETRO_SCRIPTS}/retro.ts`,
    `node ${RETRO_SCRIPTS}/flow.ts land /p/book.md WO-1`,
    `node ${RETRO_SCRIPTS}/queue.ts steer /p/book.md`,
    `node ${RETRO_SCRIPTS}/../scripts/book.ts ids /p/book.md`,
    `node ${RETRO_SCRIPTS}/book.tsx ids /p/book.md`,
    `node ${RETRO_SCRIPTS}//book.ts ids /p/book.md`,
    "node /tmp/book.ts ids /p/book.md",
    "node book.ts ids /p/book.md",
    `node -e 1 ${RETRO_SCRIPTS}/book.ts ids /p/book.md`,
    `node --import /tmp/x.ts ${RETRO_SCRIPTS}/book.ts ids /p/book.md`,
    `nodejs ${RETRO_SCRIPTS}/book.ts ids /p/book.md`,
    `/usr/bin/node ${RETRO_SCRIPTS}/book.ts ids /p/book.md`,
    `NODE_OPTIONS=--import=/tmp/x.ts ${ids}`,
    `env ${ids}`,
    `cd /p && ${ids}`,
    `(${ids})`,
    `! ${ids}`,
    `${ids} <<'RETRO_EOF'\nx\nRETRO_EOF`,
    `${record} <<'RETRO_EOF'`,
    `${record} <<'RETRO_EOF'\nx`,
    `${record} <<'RETRO_EOF'\nx\nRETRO_EOF\nrm -rf x`,
    `${record} <<'RETRO_EOF'\nRETRO_EOF\nrm -rf x\nRETRO_EOF`,
    `${record} <<'RETRO_EOF'\nx\nRETRO_EOF\n\n`,
    `${record} <<'RETRO_EOF' ; rm x\nx\nRETRO_EOF`,
    `${record} <<'RETRO_EOF' extra\nx\nRETRO_EOF`,
    `${record} <<RETRO_EOF\n$(id)\nRETRO_EOF`,
    `${record} <<"RETRO_EOF"\nx\nRETRO_EOF`,
    `${record} <<-'RETRO_EOF'\nx\nRETRO_EOF`,
    `${record} << 'RETRO_EOF'\nx\nRETRO_EOF`,
    `${record}<<'RETRO_EOF'\nx\nRETRO_EOF`,
    `${record} <<'RETRO EOF'\nx\nRETRO EOF`,
    `${record} <<'A' <<'B'\nA\nB`,
    `${record} <<<'x'`,
    `${record} <<'RETRO_EOF' WO-9\nx\nRETRO_EOF`,
  ];

  assert.deepEqual(retroVerdicts(allowed, RETRO_SCRIPTS), expected(allowed, true));
  assert.deepEqual(retroVerdicts(refused, RETRO_SCRIPTS), expected(refused, false));
  assert.equal(RETRO_AGENT, "agentic-team:retro");
  assert.equal(
    RETRO_REASON,
    "agentic-team: nothing in this call ran: retro runs only book.ts check|next|show|status|ids|metrics and retro.ts record",
  );
});

test("scripts folder is matched literally", () => {
  const rows: readonly (readonly [scriptsDir: string, command: string, mayRun: boolean])[] = [
    ["/my plugins/scripts", `node "/my plugins/scripts/book.ts" ids /p/book.md`, true],
    ["/my plugins/scripts", `node '/my plugins/scripts/retro.ts' record /p/book.md WO-1`, true],
    ["/my plugins/scripts", "node /my plugins/scripts/book.ts ids /p/book.md", false],
    ["/my", "node /my plugins/scripts/book.ts ids /p/book.md", false],
    ["/p(1)/scripts", `node "/p(1)/scripts/book.ts" ids /p/book.md`, true],
    ["/p(1)/scripts", "node /p(1)/scripts/book.ts ids /p/book.md", false],
    ["/p/v1.0/scripts", "node /p/v1.0/scripts/book.ts ids /p/book.md", true],
    ["/p/v1.0/scripts", "node /p/v1x0/scripts/book.ts ids /p/book.md", false],
    ["/p/.*/scripts", "node /p/any/scripts/book.ts ids /p/book.md", false],
    ["/p/$HOME/scripts", `node "/p/$HOME/scripts/book.ts" ids /p/book.md`, false],
  ];

  assert.deepEqual(
    rows.map(([scriptsDir, command]) => [command, retroMayRun(command, scriptsDir)]),
    rows.map(([, command, mayRun]) => [command, mayRun]),
  );
});

test("retro grammar refuses long input in bounded time", () => {
  const record = `node ${RETRO_SCRIPTS}/retro.ts record /p/book.md WO-9`;
  const filled = (unit: string): string => unit.repeat(Math.floor(MEBIBYTE / unit.length));
  const commands = [
    `${record}${filled(" ")}`,
    `${record}${filled(" a")};`,
    `${record}${filled(" 'a'")};`,
    `${record} ${filled("a")};`,
    `${record} '${filled("a")}`,
    `${record}${filled(" <<'A'")}`,
    `${record} <<'A'\n${filled("\n")}`,
    `${record} <<'A'\n${filled("A\n")}`,
  ];

  const slowOrAllowed = commands.filter((command) => {
    const startedAt = performance.now();
    const mayRun = retroMayRun(command, RETRO_SCRIPTS);
    return mayRun || performance.now() - startedAt >= TIME_LIMIT_MS;
  });

  assert.deepEqual(
    slowOrAllowed.map((command) => command.slice(0, 80)),
    [],
  );
});
