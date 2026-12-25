import { COMPLIANCE_AUDITOR, CTO, fieldTextOf, markOf, nextAction, opensNextDesign, readTargets, USER, } from "./book_core.js";
import { PLAN_NAME_PATTERN } from "./plan_core.js";
const RESEARCH_LEAD = "research-lead";
const HANDOVER_NAME = "handover.md";
const APPROVAL_PATTERN = /^approved\b/u;
const RESEARCH = { phase: "research", milestone: 0 };
const FIRST_DESIGN = { phase: "design", milestone: 1 };
export const RESEARCH_ROLES = new Set([
    RESEARCH_LEAD,
    "researcher",
    "research-synthesizer",
]);
export const STAGE_PATTERN = /^(?:research|(?:design|build|audit)-[1-9]\d*)$/u;
export function gateKind(workOrder) {
    if (workOrder.kind !== "WO" || workOrder.assignee !== USER)
        return null;
    const targets = readTargets(workOrder);
    if (targets.includes(HANDOVER_NAME))
        return "handover";
    if (targets.some((target) => PLAN_NAME_PATTERN.test(target)))
        return "design";
    return "other";
}
function approvedByUser(entry) {
    if (entry.kind !== "DEC" || fieldTextOf(entry, "By") !== USER)
        return null;
    if (!APPROVAL_PATTERN.test(fieldTextOf(entry, "Decision")))
        return null;
    return fieldTextOf(entry, "Answers");
}
function stageAfterWorkOrder(stage, workOrder) {
    const assignee = workOrder.assignee ?? "";
    if (stage === null)
        return assignee === RESEARCH_LEAD ? RESEARCH : FIRST_DESIGN;
    if (stage.phase === "research") {
        return RESEARCH_ROLES.has(assignee) || assignee === CTO ? stage : FIRST_DESIGN;
    }
    if (stage.phase === "build" && assignee === COMPLIANCE_AUDITOR)
        return { phase: "audit", milestone: stage.milestone };
    if (stage.phase === "audit" && opensNextDesign(workOrder))
        return { phase: "design", milestone: stage.milestone + 1 };
    return stage;
}
export function stagesOf(entries) {
    const designGates = new Set();
    let stage = null;
    return entries.map((entry) => {
        if (entry.kind === "WO") {
            stage = stageAfterWorkOrder(stage, entry);
            if (gateKind(entry) === "design")
                designGates.add(entry.id);
        }
        else if (stage?.phase === "design" && designGates.has(approvedByUser(entry) ?? "")) {
            stage = { phase: "build", milestone: stage.milestone };
        }
        return stage ?? FIRST_DESIGN;
    });
}
export function stageOf(entries) {
    return stagesOf(entries).at(-1) ?? FIRST_DESIGN;
}
export function firstDesignApproval(entries) {
    const approval = stagesOf(entries).findIndex((stage) => stage.phase === "build");
    return approval === -1 ? null : approval;
}
export function stageName(stage) {
    return stage.phase === "research" ? stage.phase : `${stage.phase}-${stage.milestone}`;
}
export function acceptedHandover(entries) {
    let handoverGate = null;
    let accepting = null;
    for (const entry of entries) {
        const kind = gateKind(entry);
        if (kind !== null) {
            handoverGate = kind === "handover" ? entry : null;
            accepting = null;
        }
        else if (accepting === null && handoverGate?.id === approvedByUser(entry)) {
            accepting = entry;
        }
    }
    return accepting;
}
export function nextReport(text, entries, hold) {
    return [
        `mark ${markOf(text, entries).token}`,
        `stage ${stageName(stageOf(entries))}`,
        ...(hold === null ? [] : [hold]),
        nextAction(entries),
    ].join("\n");
}
