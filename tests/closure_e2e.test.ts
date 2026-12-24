import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Entry, namedProject } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { appendDraft } from "../skills/agentic-team-flow/scripts/flow_shell.ts";
import { main as retroMain } from "../skills/agentic-team-flow/scripts/retro_shell.ts";
import { type Crew, type CrewRun, crewRun, entriesOf, printed, script } from "./crew_support.ts";
import { SESSION_ID } from "./guard_support.ts";
import { GIT_ENV, gitRepo, memoryIo } from "./support.ts";
import {
  appendEntries,
  type Call,
  entry,
  type Flow,
  flowWith,
  returnedFrom,
  runnableLines,
  runTick,
  shown,
  type Verdict,
} from "./tick_support.ts";

const SLUG = "closure-run";
const BRANCH = "feat/e2e";
const HEADER = `# Book — e2e\nSlug ${SLUG} · Branch ${BRANCH} · Base abc1234 · Started 2026-12-20\n`;
const START_MS = new Date(2026, 11, 20, 9, 0).getTime();
const STEP_MS = 60_000;
const E2E_BUDGET_MS = 60_000;
const UNPINNED_DIGEST = "00000000";
const EXPECTED_DIGEST = /: tests (?<digest>[0-9a-f]{8}) expected$/mu;
const BOOK_FILE = /^book.*\.md$/u;
const CLEAN_AUDIT = "critical none · moderate none · minor 0";
const CANDIDATES = [
  "## Candidate 1: Baseline work order closed without a baseline",
  "- Evidence: WO-5, DONE-4",
  "- Observed: the flow stalled until the user answered",
  "- Expected: the baseline is written before the work order closes",
  "- Fix: skills/agentic-team-flow/references/roles.md → name the baseline decision",
  "",
].join("\n");

Object.assign(process.env, GIT_ENV);

type Role = (workOrders: readonly Entry[]) => Promise<void> | void;

interface Handoff {
  readonly assignee: string;
  readonly title: string;
  readonly read: string;
  readonly work?: string;
}

class ClosureRun {
  readonly flow: Flow;
  readonly started: string[] = [];
  #steps = 0;
  #turn: Promise<unknown> = Promise.resolve();

  constructor(flow: Flow) {
    this.flow = flow;
  }

  now(): Date {
    this.#steps += 1;
    return new Date(START_MS + this.#steps * STEP_MS);
  }

  assertHealthy(step: string): void {
    const checked = script("book.ts", ["check", this.flow.book]);
    assert.deepEqual([checked.status, checked.stdout], [0, "ok\n"], step);
    assert.equal(readdirSync(this.flow.dir).includes("run-stop"), false, step);
  }

  tick(call: Partial<Call> = {}): Verdict {
    const verdict = runTick(this.flow, { now: this.now(), sessionId: SESSION_ID, ...call });
    this.assertHealthy(`tick ${this.#steps}: ${verdict.lines.join(" | ")}`);
    return verdict;
  }

  async append(...entries: readonly string[]): Promise<string> {
    const [exit, printedLines] = await this.tryAppend(...entries);
    assert.equal(exit, 0, printedLines);
    return printedLines;
  }

  tryAppend(...entries: readonly string[]): Promise<readonly [number, string]> {
    const { flow } = this;
    return appendDraft(flow.book, entries.join("\n\n"), this.now(), flow.root);
  }

  async run(launched: Verdict, roles: Readonly<Record<string, Role>>): Promise<CrewRun> {
    const crew: Crew = Object.fromEntries(
      Object.entries(roles).map(([name, role]) => [name, (ids) => this.#inTurn(name, role, ids)]),
    );
    const run = await crewRun(this.flow, launched, crew);
    this.started.push(...run.started);
    this.assertHealthy(`run stopped by ${run.stop}`);
    return run;
  }

  async runUntilUser(roles: Readonly<Record<string, Role>>): Promise<Verdict> {
    let verdict = this.tick();
    while (shown(verdict)[0] === "relaunch") {
      const run = await this.run(verdict, roles);
      assert.notEqual(run.stop, "error", run.items.join(" | "));
      verdict = this.tick(returnedFrom(verdict, run.stop));
    }
    return verdict;
  }

  async #inTurn(name: string, role: Role, ids: readonly string[]): Promise<string> {
    const before = this.#turn;
    const work = before.then(async () => {
      const entries = entriesOf(this.flow).filter(({ id }) => ids.includes(id));
      await role(entries);
      this.assertHealthy(`${name} ${ids.join(", ")}`);
    });
    this.#turn = work;
    await work;
    return "none";
  }
}

function doneOf(
  role: string,
  closed: readonly Entry[],
  result: string,
  evidence = "book.md",
  next = "none",
): string {
  return entry(
    `DONE-a · ${role} · ${closed[0]?.title} finished`,
    `Closes: ${closed.map(({ id }) => id).join(", ")}`,
    `Result: ${result}`,
    `Evidence: ${evidence}`,
    `Next: ${next}`,
  );
}

function workOrder(author: string, { assignee, title, read, work = "step" }: Handoff): string {
  return entry(
    `WO-a · ${author} → ${assignee} · ${title}`,
    `Read: ${read}`,
    `Do: ${work}`,
    "Done when: step done",
  );
}

function decision(author: string, title: string, verdict: string, by: string, answers: string) {
  return entry(
    `DEC-a · ${author} · ${title}`,
    `Decision: ${verdict}`,
    "Why: read and checked",
    `By: ${by}`,
    `Answers: ${answers}`,
  );
}

function milestoneOf(workOrders: readonly Entry[]): number {
  const milestone = /M(?<milestone>\d)/u.exec(workOrders[0]?.title ?? "")?.groups?.milestone;
  assert.ok(milestone !== undefined, workOrders[0]?.title);
  return Number(milestone);
}

function writeDocument(flow: Flow, name: string, ...lines: readonly string[]): void {
  writeFileSync(join(flow.dir, name), `${lines.join("\n")}\n`);
}

function writePlan(flow: Flow, milestone: number): void {
  const packet = `packets/task-${milestone}.md`;
  mkdirSync(join(flow.dir, "packets"), { recursive: true });
  writeDocument(flow, `prd-M${milestone}.md`, "# PRD", "", "### FR-1 Export");
  writeDocument(
    flow,
    `plan-M${milestone}.md`,
    ...["# Plan", "", "## Tasks"],
    `- Task ${milestone}: Export ${milestone} · Owner engineer · Deps none · Model opus · Lenses none · Risk normal · QA own · ${packet}`,
    ...["", "## Coverage", "| id | task |", "|---|---|", `| FR-1 | Task ${milestone} |`],
    ...["", "## Waves", `W1: Task ${milestone}`],
  );
  writeDocument(
    flow,
    packet,
    ...[`# Task ${milestone}: Export ${milestone}`, "Owner: engineer", ""],
    ...["## Test (exact cmd) · Done when", `- Test: \`test -d app\``],
  );
}

function roles(run: ClosureRun): Readonly<Record<string, Role>> {
  const { flow } = run;
  const failedChecks = new Set<string>();
  const handOff = (
    role: string,
    closed: readonly Entry[],
    result: string,
    next: Handoff,
    evidence?: string,
  ) => run.append(doneOf(role, closed, result, evidence, "WO-a"), workOrder(role, next));
  const commitIn = (workOrders: readonly Entry[], subject: string): string => {
    const [order] = workOrders;
    const project = order === undefined ? null : namedProject(order);
    assert.ok(order !== undefined && project !== null, "work order without a project");
    const git = gitRepo(project.path);
    mkdirSync(join(project.path, "app"), { recursive: true });
    writeFileSync(join(project.path, "app", `${order.id}.txt`), `${order.title}\n`);
    git("add", "app");
    git("commit", "--quiet", "--message", subject);
    return git("rev-parse", "--short", "HEAD");
  };
  const baseline = async (closed: readonly Entry[]): Promise<void> => {
    const plan = `plan-M${milestoneOf(closed)}.md`;
    const drafts = (digest: string): readonly string[] => [
      doneOf("git-manager", closed, "baseline green", plan),
      decision(
        "git-manager",
        "Baseline",
        `baseline ${plan} · tests ${digest} · unit: none`,
        "git-manager",
        "none",
      ),
    ];
    const [, refusal] = await run.tryAppend(...drafts(UNPINNED_DIGEST));
    const digest = EXPECTED_DIGEST.exec(refusal)?.groups?.digest;
    assert.ok(digest !== undefined, refusal);
    await run.append(...drafts(digest));
  };
  const fullSuite = (closed: readonly Entry[], plan: string) =>
    run.append(
      doneOf("git-manager", closed, "full suite green", "DEC-a"),
      decision(
        "git-manager",
        `Full suite ${plan}`,
        `full suite ${plan} · 0 new`,
        "git-manager",
        "none",
      ),
    );
  const ownWorktree = (work: string): string =>
    `${work} · Project ${join(flow.root, ".agent-docs", "worktrees", `cm-flow-${SLUG}-WO-a-wt`)}` +
    ` · branch flow/${SLUG}-WO-a`;

  return {
    architect: async (closed) => {
      const design = `technical-design-M${milestoneOf(closed)}.md`;
      writeDocument(flow, design, "# TD", "", "## Summary", "Export");
      const title = `Review TD-M${milestoneOf(closed)}`;
      await handOff("architect", closed, design, {
        assignee: "code-reviewer",
        title,
        read: design,
      });
    },
    "code-reviewer": async (closed) => {
      const milestone = milestoneOf(closed);
      await handOff("code-reviewer", closed, "TD PASS · facts 3, wrong 0", {
        assignee: "planner",
        title: `Plan M${milestone}`,
        read: `technical-design-M${milestone}.md`,
      });
    },
    planner: async (closed) => {
      const milestone = milestoneOf(closed);
      writePlan(flow, milestone);
      await handOff("planner", closed, "plan + packets", {
        assignee: "user",
        title: `Plan gate M${milestone}`,
        read: `plan-M${milestone}.md`,
        work: "approve → git-manager · amend → planner",
      });
    },
    cto: async (closed) => {
      await run.append(doneOf("cto", closed, "nothing missing in the design"));
    },
    engineer: async (closed) => {
      const sha = commitIn(closed, "feat(app): export");
      await run.append(doneOf("engineer", closed, "built", sha));
    },
    "qa-verifier": async (closed) => {
      const title = closed[0]?.title ?? "";
      if (title === "QA gap G1") {
        await run.append(doneOf("qa-verifier", closed, "Gap G1 PASS"));
        return;
      }
      const verdict = title === "QA Task 1" && failedChecks.size < 2 ? "FAIL" : "PASS";
      if (verdict === "FAIL") failedChecks.add(closed[0]?.id ?? "");
      await run.append(
        doneOf("qa-verifier", closed, `${title.replace("QA ", "")} ${verdict}`, "test -d app → 0"),
      );
    },
    "compliance-auditor": async (closed) => {
      const title = closed[0]?.title ?? "";
      if (title === "Audit M1") {
        await handOff("compliance-auditor", closed, CLEAN_AUDIT, {
          assignee: "architect",
          title: "Design M2",
          read: "roadmap.md",
        });
      } else if (title === "Audit M2") {
        await handOff("compliance-auditor", closed, "critical none · moderate G1 · minor 0", {
          assignee: "git-manager",
          title: "Close gap G1",
          read: "compliance-audit-M2.md",
        });
      } else {
        await handOff("compliance-auditor", closed, CLEAN_AUDIT, {
          assignee: "git-manager",
          title: "Handover start",
          read: "compliance-audit-M2.md",
        });
      }
    },
    "git-manager": async (workOrders) => {
      for (const closed of workOrders.map((order) => [order])) {
        const title = closed[0]?.title ?? "";
        const plan = /^Full suite (?<plan>\S+)$/u.exec(title)?.groups?.plan;
        const routed = /^Route (?<workOrder>WO-\d+)$/u.exec(title)?.groups?.workOrder;
        const landed = entriesOf(flow).find(({ id }) => id === routed);
        if (title === "Build start M1") {
          await run.append(doneOf("git-manager", closed, "build started"));
        } else if (title.startsWith("Baseline ")) {
          await baseline(closed);
        } else if (plan !== undefined) {
          await fullSuite(closed, plan);
        } else if (title === "Close gap G1") {
          await handOff("git-manager", closed, "gap fix open", {
            assignee: "engineer",
            title: "Fix gap G1",
            read: "compliance-audit-M2.md",
            work: ownWorktree("fix G1, TDD, commit"),
          });
        } else if (title === "Handover start") {
          await handOff("git-manager", closed, "docs open", {
            assignee: "tech-writer",
            title: "Handover docs",
            read: "prd-M2.md",
            work: ownWorktree("handover.md + docs"),
          });
        } else if (landed?.title === "Fix gap G1") {
          await handOff("git-manager", closed, "gap QA open", {
            assignee: "qa-verifier",
            title: "QA gap G1",
            read: "compliance-audit-M2.md",
            work: ownWorktree("verify G1"),
          });
        } else if (landed?.title === "QA gap G1") {
          await handOff("git-manager", closed, "gap closed", {
            assignee: "compliance-auditor",
            title: "Re-audit M2",
            read: "compliance-audit-M2.md; prd-M2.md",
          });
        } else {
          assert.equal(landed?.title, "Handover docs", title);
          await run.append(doneOf("git-manager", closed, "docs landed, nothing kept"));
        }
      }
    },
    "tech-writer": async (closed) => {
      writeDocument(flow, "handover.md", "# Handover", "", "## Summary", "Export works");
      const sha = commitIn(closed, "docs: describe the export");
      const gate = {
        assignee: "user",
        title: "Handover gate",
        read: "handover.md",
        work: "approve → none · amend → tech-writer",
      };
      await handOff("tech-writer", closed, "handover.md", gate, sha);
    },
    retro: (closed) => {
      const { io, outLines, errLines } = memoryIo(run.now());
      const argv = ["record", flow.book, closed[0]?.id ?? ""];
      const exit = retroMain(argv, { ...io, input: () => CANDIDATES });
      assert.deepEqual([exit, errLines], [0, []], outLines.join("\n"));
    },
  };
}

function bookFiles(flow: Flow): readonly string[] {
  return readdirSync(flow.dir)
    .filter((name) => BOOK_FILE.test(name))
    .sort();
}

function openGate(flow: Flow, title: string): string {
  const gate = entriesOf(flow).findLast((candidate) => candidate.title === title);
  assert.ok(gate !== undefined, title);
  return gate.id;
}

function approve(run: ClosureRun, title: string, next: Handoff | null): Promise<string> {
  const gate = openGate(run.flow, title);
  return run.append(
    decision("dispatcher", title, "approved", "user", gate),
    ...(next === null ? [] : [workOrder("dispatcher", next)]),
  );
}

function gitFlow(entries: readonly string[]): Flow {
  const flow = flowWith(HEADER, entries);
  const git = gitRepo(flow.root);
  git("commit", "--quiet", "--allow-empty", "--message", "chore: base");
  git("switch", "--quiet", "--create", BRANCH);
  return flow;
}

test("milestone flow from design review to done", async (t) => {
  const startedAt = performance.now();
  const flow = gitFlow([
    entry(
      "WO-1 · 2026-12-20 09:00 · dispatcher → architect · Design M1",
      "Read: roadmap.md",
      "Do: technical-design-M1.md",
      "Done when: TD written",
    ),
  ]);
  const run = new ClosureRun(flow);
  const crew = roles(run);

  const firstGate = await run.runUntilUser(crew);
  assert.deepEqual(run.started, ["architect WO-1", "code-reviewer WO-2", "planner WO-3"]);
  assert.equal(shown(firstGate)[1], "WO-4 → user · Plan gate M1");

  await approve(run, "Plan gate M1", {
    assignee: "git-manager",
    title: "Build start M1",
    read: "plan-M1.md",
  });
  const stalled = await run.runUntilUser(crew);
  assert.match(shown(stalled)[1] ?? "", /^say stalled flow: /u);

  await run.append(
    workOrder("dispatcher", {
      assignee: "git-manager",
      title: "Baseline M1",
      read: "plan-M1.md",
    }),
  );
  const secondGate = await run.runUntilUser(crew);
  assert.match(shown(secondGate)[1] ?? "", / → user · Plan gate M2$/u);
  assert.deepEqual(bookFiles(flow), ["book-M1.md", "book.md"]);

  await approve(run, "Plan gate M2", {
    assignee: "git-manager",
    title: "Baseline M2",
    read: "plan-M2.md",
  });
  const handoverGate = await run.runUntilUser(crew);
  assert.match(shown(handoverGate)[1] ?? "", / → user · Handover gate$/u);
  const gateShown = printed("book.ts", ["show", flow.book, openGate(flow, "Handover gate")]);
  assert.deepEqual(
    gateShown.filter((line) => /^(relaunches|critical|second)/u.test(line)),
    ["relaunches by hand: 1", "critical + moderate gaps: 1", "second QA FAILs: 1"],
  );

  const agentsBeforeRetro = run.started.length;
  const accepted = (await approve(run, "Handover gate", null)).trim();
  const finished = await run.runUntilUser(crew);

  assert.deepEqual(
    run.started.slice(agentsBeforeRetro).map((label) => label.split(" ")[0]),
    ["retro"],
  );
  assert.deepEqual(shown(finished).slice(0, 3), [
    "done",
    `say handover ${flow.dir}/handover.md accepted by ${accepted}`,
    `say retro ${flow.dir}/retro/${accepted}.md`,
  ]);
  assert.equal(readFileSync(join(flow.dir, "retro", `${accepted}.md`), "utf8"), CANDIDATES);
  assert.deepEqual(bookFiles(flow), ["book-M1.md", "book.md"]);
  const elapsedMs = performance.now() - startedAt;
  t.diagnostic(`${run.started.length} agents in ${Math.round(elapsedMs)} ms`);
  assert.ok(elapsedMs <= E2E_BUDGET_MS, `${Math.round(elapsedMs)} ms`);
});

test("retro that never reports", async () => {
  const flow = flowWith(HEADER, [
    entry(
      "WO-1 · 2026-12-20 08:00 · dispatcher → tech-writer · Handover docs",
      "Read: brief.md",
      "Do: handover.md",
      "Done when: gate open",
    ),
    entry(
      "DONE-1 · 2026-12-20 08:10 · tech-writer · Handover written",
      "Closes: WO-1",
      "Result: handover.md",
      "Evidence: handover.md:1",
      "Next: WO-2",
    ),
    entry(
      "WO-2 · 2026-12-20 08:20 · tech-writer → user · Handover gate",
      "Read: handover.md",
      "Do: approve → none · amend → tech-writer",
      "Done when: handover accepted or amended",
    ),
  ]);
  const run = new ClosureRun(flow);
  run.tick();
  appendEntries(
    flow,
    entry(
      "DEC-1 · 2026-12-20 08:30 · dispatcher · Handover gate",
      "Decision: approved",
      "Why: read and checked",
      "By: user",
      "Answers: WO-2",
    ),
  );

  const launched = run.tick();
  const retro = await run.run(launched, { retro: () => {} });
  const finished = run.tick({ ...returnedFrom(launched, retro.stop, retro.items.join("\n")) });
  const later = run.tick();

  assert.deepEqual(runnableLines(launched), ["WO-3 → retro · Retro"]);
  assert.deepEqual([retro.stop, run.started], ["error", ["retro WO-3", "retro WO-3"]]);
  assert.deepEqual(shown(finished).slice(0, 3), [
    "done",
    `say handover ${flow.dir}/handover.md accepted by DEC-1`,
    "say retro missing",
  ]);
  assert.deepEqual(shown(later), shown(finished));
});
