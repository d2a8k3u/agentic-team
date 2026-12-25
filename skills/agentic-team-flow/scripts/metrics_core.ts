import {
  auditGapsOf,
  COMPLIANCE_AUDITOR,
  currentRole,
  type Entry,
  fieldTextOf,
  gapVerdictsOf,
  QA_VERIFIER,
  type Verdict,
  verdictsOf,
} from "./book_core.ts";
import { type Metric, type RestartRead, relaunchesByHand } from "./restart_core.ts";
import { firstDesignApproval, stagesOf } from "./stage_core.ts";

export type { Metric } from "./restart_core.ts";

const NO_AUDIT = "no audit yet";
const NO_QA_VERDICT = "no QA verdict yet";
const REPEATED_FAILS = 2;

interface Report<Content> {
  readonly milestone: number;
  readonly content: Content;
}

type Reports<Content> =
  | { readonly kind: "reports"; readonly reports: readonly Report<Content>[] }
  | { readonly kind: "unknown"; readonly reason: string };

function reportsOf<Content>(
  entries: readonly Entry[],
  role: string,
  contentOf: (result: string) => Content | null,
  noneYet: string,
): Reports<Content> {
  const reports: Report<Content>[] = [];
  for (const [index, { milestone }] of stagesOf(entries).entries()) {
    const entry = entries[index];
    if (entry?.kind !== "DONE" || currentRole(entry.author) !== role) continue;
    const content = contentOf(fieldTextOf(entry, "Result"));
    if (content === null) return { kind: "unknown", reason: `${entry.id} unparsable` };
    reports.push({ milestone, content });
  }
  return reports.length === 0 ? { kind: "unknown", reason: noneYet } : { kind: "reports", reports };
}

function gapCount(entries: readonly Entry[]): Metric {
  const audits = reportsOf(entries, COMPLIANCE_AUDITOR, auditGapsOf, NO_AUDIT);
  if (audits.kind === "unknown") return audits;
  const gaps = audits.reports.flatMap(({ milestone, content }) =>
    [...content.critical, ...content.moderate].map((gap) => `${milestone} ${gap}`),
  );
  return { kind: "count", value: new Set(gaps).size };
}

function qaVerdictsOf(result: string): ReadonlyMap<number | string, Verdict> | null {
  return verdictsOf(result) ?? gapVerdictsOf(result);
}

function repeatedFailCount(entries: readonly Entry[]): Metric {
  const checks = reportsOf(entries, QA_VERIFIER, qaVerdictsOf, NO_QA_VERDICT);
  if (checks.kind === "unknown") return checks;
  const fails = new Map<string, number>();
  for (const { milestone, content } of checks.reports) {
    for (const [subject, verdict] of content) {
      const key = `${milestone} ${subject}`;
      if (verdict === "FAIL") fails.set(key, (fails.get(key) ?? 0) + 1);
    }
  }
  const repeated = [...fails.values()].filter((count) => count >= REPEATED_FAILS);
  return { kind: "count", value: repeated.length };
}

function metricLine(label: string, metric: Metric): string {
  return `${label}: ${metric.kind === "count" ? metric.value : `unknown (${metric.reason})`}`;
}

export function metricLines(entries: readonly Entry[], restarts: RestartRead): readonly string[] {
  return [
    metricLine("relaunches by hand", relaunchesByHand(restarts, firstDesignApproval(entries))),
    metricLine("critical + moderate gaps", gapCount(entries)),
    metricLine("second QA FAILs", repeatedFailCount(entries)),
  ];
}
