import {
  COMPLIANCE_AUDITOR,
  CTO,
  type Entry,
  fieldTextOf,
  markOf,
  nextAction,
  opensNextDesign,
  readTargets,
  USER,
} from "./book_core.ts";
import { PLAN_NAME_PATTERN } from "./plan_core.ts";

export type Phase = "research" | "design" | "build" | "audit";

export interface Stage {
  readonly phase: Phase;
  readonly milestone: number;
}

export type GateKind = "design" | "handover" | "other";

const RESEARCH_LEAD = "research-lead";
const HANDOVER_NAME = "handover.md";
const APPROVAL_PATTERN = /^approved\b/u;
const RESEARCH: Stage = { phase: "research", milestone: 0 };
const FIRST_DESIGN: Stage = { phase: "design", milestone: 1 };

export const RESEARCH_ROLES: ReadonlySet<string> = new Set([
  RESEARCH_LEAD,
  "researcher",
  "research-synthesizer",
]);
export const STAGE_PATTERN = /^(?:research|(?:design|build|audit)-[1-9]\d*)$/u;

export function gateKind(workOrder: Entry): GateKind | null {
  if (workOrder.kind !== "WO" || workOrder.assignee !== USER) return null;
  const targets = readTargets(workOrder);
  if (targets.includes(HANDOVER_NAME)) return "handover";
  if (targets.some((target) => PLAN_NAME_PATTERN.test(target))) return "design";
  return "other";
}

function approvedByUser(entry: Entry): string | null {
  if (entry.kind !== "DEC" || fieldTextOf(entry, "By") !== USER) return null;
  if (!APPROVAL_PATTERN.test(fieldTextOf(entry, "Decision"))) return null;
  return fieldTextOf(entry, "Answers");
}

function stageAfterWorkOrder(stage: Stage | null, workOrder: Entry): Stage {
  const assignee = workOrder.assignee ?? "";
  if (stage === null) return assignee === RESEARCH_LEAD ? RESEARCH : FIRST_DESIGN;
  if (stage.phase === "research") {
    return RESEARCH_ROLES.has(assignee) || assignee === CTO ? stage : FIRST_DESIGN;
  }
  if (stage.phase === "build" && assignee === COMPLIANCE_AUDITOR)
    return { phase: "audit", milestone: stage.milestone };
  if (stage.phase === "audit" && opensNextDesign(workOrder))
    return { phase: "design", milestone: stage.milestone + 1 };
  return stage;
}

export function stagesOf(entries: readonly Entry[]): readonly Stage[] {
  const designGates = new Set<string>();
  let stage: Stage | null = null;
  return entries.map((entry) => {
    if (entry.kind === "WO") {
      stage = stageAfterWorkOrder(stage, entry);
      if (gateKind(entry) === "design") designGates.add(entry.id);
    } else if (stage?.phase === "design" && designGates.has(approvedByUser(entry) ?? "")) {
      stage = { phase: "build", milestone: stage.milestone };
    }
    return stage ?? FIRST_DESIGN;
  });
}

export function stageOf(entries: readonly Entry[]): Stage {
  return stagesOf(entries).at(-1) ?? FIRST_DESIGN;
}

export function firstDesignApproval(entries: readonly Entry[]): number | null {
  const approval = stagesOf(entries).findIndex((stage) => stage.phase === "build");
  return approval === -1 ? null : approval;
}

export function stageName(stage: Stage): string {
  return stage.phase === "research" ? stage.phase : `${stage.phase}-${stage.milestone}`;
}

export function acceptedHandover(entries: readonly Entry[]): Entry | null {
  let handoverGate: Entry | null = null;
  let accepting: Entry | null = null;
  for (const entry of entries) {
    const kind = gateKind(entry);
    if (kind !== null) {
      handoverGate = kind === "handover" ? entry : null;
      accepting = null;
    } else if (accepting === null && handoverGate?.id === approvedByUser(entry)) {
      accepting = entry;
    }
  }
  return accepting;
}

export function nextReport(text: string, entries: readonly Entry[], hold: string | null): string {
  return [
    `mark ${markOf(text, entries).token}`,
    `stage ${stageName(stageOf(entries))}`,
    ...(hold === null ? [] : [hold]),
    nextAction(entries),
  ].join("\n");
}
