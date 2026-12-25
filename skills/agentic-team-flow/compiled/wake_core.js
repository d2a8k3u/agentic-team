import { formatInZone } from "./reset_core.js";
import { reserveResets } from "./tick_core.js";
export const WAKE_POLL_MS = 60_000;
export const WAKE_MARGIN_SECONDS = 120;
export const FLOW_DIR_PATTERN = /^[a-z0-9-]+$/u;
const LINE_PREFIX = "agentic-team wake: ";
const PRINTABLE_SLUG = /^[a-z0-9-]+$/u;
const DATE_RANGE_SECONDS = 8_640_000_000_000;
export const NOTHING_REMEMBERED = {
    seen: new Map(),
    printed: new Set(),
    reported: new Set(),
};
function resetKey(slug, epoch) {
    return `${slug}@${epoch}`;
}
function isCalendarTime(epoch) {
    return Math.abs(epoch) <= DATE_RANGE_SECONDS;
}
function resetsOf(marker, usageResets) {
    const waitedFor = marker.wakeAt === null ? [] : [marker.wakeAt];
    const sinceLaunch = usageResets.filter((reset) => reset >= marker.since);
    return [...waitedFor, ...sinceLaunch].filter(isCalendarTime);
}
export function observe(seen, flows, usage, nowSeconds) {
    const usageResets = reserveResets(usage, nowSeconds);
    const observed = flows.flatMap(({ marker }) => resetsOf(marker, usageResets).map((epoch) => [
        resetKey(marker.slug, epoch),
        epoch,
    ]));
    return new Map([...seen, ...observed]);
}
function wakeLine(slug, epoch, zone) {
    const [, time, offset] = formatInZone(epoch, zone).split(" ");
    return `${LINE_PREFIX}usage reset ${time} ${offset} passed · resume team flow ${slug}`;
}
export function dueLines(seen, flows, nowSeconds, printed, zone) {
    const slugs = new Set(flows.map(({ marker }) => marker.slug));
    const printable = [...slugs].filter((slug) => PRINTABLE_SLUG.test(slug));
    const due = printable.flatMap((slug) => [...seen]
        .filter(([key, epoch]) => key === resetKey(slug, epoch) && !printed.has(key))
        .filter(([, epoch]) => nowSeconds >= epoch + WAKE_MARGIN_SECONDS)
        .map(([key, epoch]) => ({ key, line: wakeLine(slug, epoch, zone) })));
    return {
        lines: due.map(({ line }) => line),
        printed: new Set([...printed, ...due.map(({ key }) => key)]),
    };
}
export function ownFlows(flows, root) {
    return flows.filter(({ marker }) => marker.root === root);
}
function failureLines(failureCodes, reported) {
    const fresh = [...new Set(failureCodes)].filter((code) => !reported.has(code));
    return {
        lines: fresh.map((code) => `${LINE_PREFIX}marker unreadable (${code})`),
        printed: new Set([...reported, ...fresh]),
    };
}
export function wakePoll(memory, facts) {
    const flows = ownFlows(facts.flows, facts.root);
    const seen = observe(memory.seen, flows, facts.usage, facts.nowSeconds);
    const unreadable = failureLines(facts.failureCodes, memory.reported);
    const due = dueLines(seen, flows, facts.nowSeconds, memory.printed, facts.zone);
    return {
        lines: [...unreadable.lines, ...due.lines],
        memory: { seen, printed: due.printed, reported: unreadable.printed },
    };
}
