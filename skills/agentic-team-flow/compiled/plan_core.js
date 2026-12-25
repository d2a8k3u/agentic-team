import { createHash } from "node:crypto";
import { contentLines, fieldValue, GIT_MANAGER, PACKET_OWNER_PATTERN, PACKETS_DIR_NAME, READ_SEPARATOR, SECTION_PREFIX, TABLE_EDGE, USER, } from "./book_core.js";
const PLANNER = "planner";
const PLAN_OWNERS = ["engineer", "tech-writer"];
const REVIEWER_ROLES = [
    "code-reviewer",
    "security-reviewer",
    "performance-reviewer",
];
const TASKS_HEADING = "## Tasks";
const COVERAGE_HEADING = "## Coverage";
const WAVES_HEADING = "## Waves";
const PACKET_TEST_HEADING = "## Test (exact cmd) · Done when";
const LIST_PREFIX = "- ";
const AMENDMENT_PREFIX = ">";
const NONE = "none";
const RISK_NORMAL = "normal";
const BATCH_PREFIX = "batch ";
const TASK_REF_PREFIX = "Task ";
const TASK_LIST_SEPARATOR = ", ";
const LENS_SEPARATOR = ", ";
const COVERAGE_ID_SEPARATOR = ",";
const WAVE_SEPARATOR = "→";
const WAVE_TASK_SEPARATOR = " ∥ ";
const DECISION_SEPARATOR = " · ";
const PLACEHOLDER_OPEN = "{";
const PACKET_TEST_PREFIX = "- Test:";
const DIGEST_HEX_CHARS = 8;
const TASK_LINE_PATTERN = /^- Task (?<number>[1-9]\d*): (?<title>\S.*?) · Owner (?<owner>[a-z-]+)(?: · Repo (?<repo>\S+))? · Deps (?<deps>none|Task [1-9]\d*(?:, Task [1-9]\d*)*) · Model (?<model>sonnet|opus|fable) · Lenses (?<lenses>none|[a-z-]+(?:, [a-z-]+)*) · Risk (?<risk>normal|high \(.+\)) · QA (?<qa>own|spot-check|batch B[1-9]\d*) · (?<packet>\S+)$/u;
const WAVE_PATTERN = /^W(?<index>[1-9]\d*): (?<tasks>Task [1-9]\d*(?: ∥ Task [1-9]\d*)*)$/u;
const COVERAGE_ROW_PATTERN = /^\|(?<ids>[^|]+)\|(?<tasks>[^|]+)\|$/u;
const TASK_LIST_PATTERN = /^Task [1-9]\d*(?:, Task [1-9]\d*)*$/u;
const TABLE_SEPARATOR_PATTERN = /^\|(?:\s*:?-+:?\s*\|)+$/u;
const PACKET_TEST_PATTERN = /^- Test: `(?<command>.+)`$/u;
export const PLAN_NAME_PATTERN = /^plan(?<milestone>-M\d+)?\.md$/u;
const BASELINE_PATTERN = /^baseline (?<plan>\S+)(?: · |$)/u;
const TESTS_TOKEN_PATTERN = new RegExp(`^tests (?<digest>[0-9a-f]{${DIGEST_HEX_CHARS}})$`, "u");
const PRD_ID_PATTERN = /^[#\s-]*(?<id>N?FR-\d+)\b/u;
function group(match, name) {
    const value = match.groups?.[name];
    if (value === undefined)
        throw new RangeError(`pattern group ${name} did not match`);
    return value;
}
function isContent(line) {
    const trimmed = line.trim();
    return trimmed !== "" && !trimmed.startsWith(AMENDMENT_PREFIX);
}
function sectionLines(lines, heading) {
    const section = [];
    let inside = false;
    for (const [index, line] of lines.entries()) {
        if (line.startsWith(SECTION_PREFIX))
            inside = line.startsWith(heading);
        else if (inside && isContent(line))
            section.push([index + 1, line]);
    }
    return section;
}
function taskRefs(list, separator) {
    return list.split(separator).map((ref) => Number(ref.slice(TASK_REF_PREFIX.length)));
}
function qaMode(qa) {
    if (qa === "own" || qa === "spot-check")
        return { kind: qa };
    return { kind: "batch", batch: qa.slice(BATCH_PREFIX.length) };
}
function taskOf(match) {
    const deps = group(match, "deps");
    const lenses = group(match, "lenses");
    return {
        number: Number(group(match, "number")),
        title: group(match, "title"),
        owner: group(match, "owner"),
        repo: match.groups?.repo ?? null,
        deps: deps === NONE ? [] : taskRefs(deps, TASK_LIST_SEPARATOR),
        model: group(match, "model"),
        lenses: lenses === NONE ? [] : lenses.split(LENS_SEPARATOR),
        riskHigh: group(match, "risk") !== RISK_NORMAL,
        qa: qaMode(group(match, "qa")),
        packet: group(match, "packet"),
    };
}
function packetPathOf(task) {
    return `${PACKETS_DIR_NAME}/task-${task}.md`;
}
function parseTasks(lines) {
    const tasks = [];
    const problems = [];
    for (const [number, line] of lines) {
        if (!line.startsWith(LIST_PREFIX))
            continue;
        const match = TASK_LINE_PATTERN.exec(line);
        if (match === null)
            problems.push(`line ${number}: bad task line`);
        else
            tasks.push(taskOf(match));
    }
    return { tasks, problems };
}
function taskProblems(tasks, known) {
    const seen = new Set();
    const twice = new Set();
    for (const { number } of tasks) {
        if (seen.has(number))
            twice.add(number);
        seen.add(number);
    }
    const duplicates = [...twice].map((number) => `Task ${number} twice`);
    const deps = tasks.flatMap((task) => task.deps.flatMap((dep) => {
        if (dep === task.number)
            return [`Task ${task.number} depends on itself`];
        return known.has(dep) ? [] : [`Task ${task.number} Deps Task ${dep} unknown`];
    }));
    const packets = tasks
        .filter((task) => task.packet !== packetPathOf(task.number))
        .map((task) => `Task ${task.number} packet must be ${packetPathOf(task.number)}`);
    return [...duplicates, ...deps, ...packets];
}
function parseWaves(lines) {
    const joined = lines
        .map(([, line]) => line)
        .filter((line) => !line.startsWith(LIST_PREFIX))
        .map((line) => line.trim())
        .join(" ");
    if (joined === "")
        return { waves: [], problems: [] };
    const waves = [];
    const problems = [];
    for (const [index, segment] of joined.split(WAVE_SEPARATOR).entries()) {
        const position = index + 1;
        const match = WAVE_PATTERN.exec(segment.trim());
        if (match === null || Number(group(match, "index")) !== position) {
            problems.push(`Waves: bad wave ${position}`);
        }
        else {
            waves.push(taskRefs(group(match, "tasks"), WAVE_TASK_SEPARATOR));
        }
    }
    return { waves, problems };
}
function waveProblems(tasks, waves, known) {
    const wavesOf = new Map();
    const unknown = [];
    for (const [wave, members] of waves.entries()) {
        for (const member of members) {
            if (!known.has(member))
                unknown.push(`Waves name unknown Task ${member}`);
            wavesOf.set(member, [...(wavesOf.get(member) ?? []), wave]);
        }
    }
    const membership = [...known].flatMap((task) => {
        const count = wavesOf.get(task)?.length ?? 0;
        if (count === 0)
            return [`Task ${task} in no wave`];
        return count > 1 ? [`Task ${task} in ${count} waves`] : [];
    });
    const singleWave = (task) => {
        const found = wavesOf.get(task);
        return found?.length === 1 ? (found[0] ?? null) : null;
    };
    const order = tasks.flatMap((task) => {
        const wave = singleWave(task.number);
        return task.deps
            .filter((dep) => dep !== task.number && known.has(dep))
            .filter((dep) => {
            const depWave = singleWave(dep);
            return wave !== null && depWave !== null && depWave >= wave;
        })
            .map((dep) => `Task ${task.number} Deps Task ${dep} not in an earlier wave`);
    });
    return [...unknown, ...membership, ...order];
}
function isTableSeparator(line) {
    return TABLE_SEPARATOR_PATTERN.test(line.trim());
}
function parseCoverage(lines, known) {
    const rows = lines.filter(([, line]) => line.trim().startsWith(TABLE_EDGE));
    const coverage = new Map();
    const problems = [];
    for (const [index, [number, line]] of rows.entries()) {
        const next = rows[index + 1];
        if (isTableSeparator(line) || (next !== undefined && isTableSeparator(next[1])))
            continue;
        const match = COVERAGE_ROW_PATTERN.exec(line.trim());
        const ids = match === null ? [] : group(match, "ids").split(COVERAGE_ID_SEPARATOR);
        const taskCell = match === null ? "" : group(match, "tasks").trim();
        const items = ids.map((id) => id.trim());
        if (!TASK_LIST_PATTERN.test(taskCell) || items.includes("")) {
            problems.push(`line ${number}: bad coverage row`);
            continue;
        }
        const tasks = taskRefs(taskCell, TASK_LIST_SEPARATOR);
        for (const task of tasks.filter((ref) => !known.has(ref))) {
            problems.push(`Coverage row names unknown Task ${task}`);
        }
        for (const item of items) {
            coverage.set(item, [...new Set([...(coverage.get(item) ?? []), ...tasks])]);
        }
    }
    return { coverage, problems };
}
export function parsePlan(name, text) {
    const lines = contentLines(text);
    const parsedTasks = parseTasks(sectionLines(lines, TASKS_HEADING));
    const { tasks } = parsedTasks;
    const known = new Set(tasks.map((task) => task.number));
    const parsedWaves = parseWaves(sectionLines(lines, WAVES_HEADING));
    const { waves } = parsedWaves;
    const membership = parsedWaves.problems.length === 0 ? waveProblems(tasks, waves, known) : [];
    const parsedCoverage = parseCoverage(sectionLines(lines, COVERAGE_HEADING), known);
    const problems = [
        ...parsedTasks.problems,
        ...taskProblems(tasks, known),
        ...parsedWaves.problems,
        ...membership,
        ...parsedCoverage.problems,
    ].map((problem) => `${name}: ${problem}`);
    if (problems.length > 0)
        return { plan: null, problems };
    return { plan: { name, tasks, waves, coverage: parsedCoverage.coverage }, problems };
}
export function packetTest(packet) {
    const testLines = sectionLines(contentLines(packet), PACKET_TEST_HEADING)
        .map(([, line]) => line.trimEnd())
        .filter((line) => line.startsWith(PACKET_TEST_PREFIX));
    const [only] = testLines;
    if (testLines.length !== 1 || only === undefined)
        return null;
    return PACKET_TEST_PATTERN.exec(only)?.groups?.command ?? null;
}
function packetOwners(packet) {
    return contentLines(packet).flatMap((line) => {
        const owner = PACKET_OWNER_PATTERN.exec(line)?.[1];
        return owner === undefined ? [] : [owner];
    });
}
function packetCheck(task, packet) {
    if (packet === null)
        return [`${task.packet} missing`];
    const owners = packetOwners(packet)
        .filter((owner) => owner !== task.owner)
        .map((owner) => `${task.packet} Owner ${owner} ≠ plan owner ${task.owner}`);
    const command = packetTest(packet);
    if (command === null)
        return [...owners, `${task.packet} needs exactly one Test line`];
    const placeholder = command.includes(PLACEHOLDER_OPEN)
        ? [`${task.packet} Test cmd holds ${PLACEHOLDER_OPEN}`]
        : [];
    return [...owners, ...placeholder];
}
function roleProblems(planName, task, owners, reviewers) {
    const owner = owners.includes(task.owner)
        ? []
        : [`${planName}: Task ${task.number} Owner ${task.owner} is not ${PLAN_OWNERS.join(" or ")}`];
    const lenses = task.lenses
        .filter((lens) => !reviewers.includes(lens))
        .map((lens) => `${planName}: Task ${task.number} Lenses ${lens} is not a reviewer`);
    return [...owner, ...lenses];
}
function batchProblems(plan) {
    const reposOf = new Map();
    for (const task of plan.tasks) {
        if (task.qa.kind !== "batch")
            continue;
        const repos = reposOf.get(task.qa.batch) ?? new Set();
        if (task.repo !== null)
            repos.add(task.repo);
        reposOf.set(task.qa.batch, repos);
    }
    return [...reposOf]
        .filter(([, repos]) => repos.size > 1)
        .map(([batch, repos]) => `${plan.name}: batch ${batch} spans repos ${[...repos].sort().join(", ")}`);
}
function prdIds(prd) {
    const ids = contentLines(prd).flatMap((line) => {
        const id = PRD_ID_PATTERN.exec(line)?.groups?.id;
        return id === undefined ? [] : [id];
    });
    return [...new Set(ids)];
}
export function planProblems(plan, prd, packets, roles) {
    const owners = PLAN_OWNERS.filter((role) => roles.has(role));
    const reviewers = REVIEWER_ROLES.filter((role) => roles.has(role));
    const perTask = plan.tasks.flatMap((task) => [
        ...packetCheck(task, packets.get(task.number) ?? null),
        ...roleProblems(plan.name, task, owners, reviewers),
    ]);
    const uncovered = prd === null
        ? []
        : prdIds(prd)
            .filter((id) => !plan.coverage.has(id))
            .map((id) => `${plan.name} Coverage: ${id} has no task`);
    return [...perTask, ...batchProblems(plan), ...uncovered];
}
function planTokens(entry) {
    if (entry.kind === "DEC" && entry.author === GIT_MANAGER) {
        const plan = BASELINE_PATTERN.exec(fieldValue(entry, "Decision"))?.groups?.plan;
        return plan === undefined ? [] : [plan];
    }
    if (entry.kind === "WO" && entry.author === PLANNER && entry.assignee === USER) {
        return fieldValue(entry, "Read")
            .split(READ_SEPARATOR)
            .map((token) => token.trim());
    }
    return [];
}
export function planNameOf(entry) {
    return planTokens(entry).find((token) => PLAN_NAME_PATTERN.test(token)) ?? null;
}
export function prdNameOf(plan) {
    const match = PLAN_NAME_PATTERN.exec(plan);
    if (match === null)
        throw new RangeError(`${plan} is not a plan name`);
    return `prd${match.groups?.milestone ?? ""}.md`;
}
export function testDigest(plan, packets) {
    const commands = plan.tasks.map((task) => {
        const packet = packets.get(task.number) ?? null;
        return packet === null ? "" : (packetTest(packet) ?? "");
    });
    return createHash("sha256").update(commands.join("\n")).digest("hex").slice(0, DIGEST_HEX_CHARS);
}
export function baselineProblems(entry, plan, packets) {
    const digest = testDigest(plan, packets);
    const pinned = fieldValue(entry, "Decision")
        .split(DECISION_SEPARATOR)
        .map((part) => TESTS_TOKEN_PATTERN.exec(part)?.groups?.digest)
        .find((token) => token !== undefined);
    return pinned === digest ? [] : [`baseline ${plan.name}: tests ${digest} expected`];
}
