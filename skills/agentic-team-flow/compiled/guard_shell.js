import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { AGENT_DOCS } from "./book_core.js";
import { RecordRefused, workOrderIn } from "./deferred_core.js";
import { recordDeferred } from "./deferred_shell.js";
import { flowAgentRole, OVERSIZED_REASON, RETRO_AGENT, RETRO_REASON, reasonFor, retroMayRun, rulingOf, } from "./guard_core.js";
import { flowMarkers } from "./marker_shell.js";
import { isSystemError } from "./paths.js";
import { rosterRoles } from "./roster.js";
import { utf8OrNull } from "./text.js";
import { fieldsOf, parsedJson } from "./usage_core.js";
export const HOOK_INPUT_MAX_BYTES = 1_048_576;
const HOOK_EVENT = "PreToolUse";
const FAILURE_PREFIX = "agentic-team guard: ";
const MALFORMED_INPUT = "malformed-input";
const UNKNOWN_FAILURE = "unknown";
const MS_PER_SECOND = 1_000;
const NO_WORKING_DIRECTORY = "call names no absolute working directory";
const UNTOUCHED = { out: "", err: "" };
const NO_FLOW = { kind: "none" };
const SCRIPTS_DIR = join(import.meta.dirname, "..", "scripts");
export function replyTo(bytes, projectDir, now) {
    if (bytes.length > HOOK_INPUT_MAX_BYTES)
        return denied(OVERSIZED_REASON);
    return guarded(parsedHookInput(bytes), projectDir, now);
}
export function failureReply(error) {
    if (isSystemError(error) && error.code !== undefined)
        return failed(error.code);
    return failed(error instanceof Error ? error.name : UNKNOWN_FAILURE);
}
function parsedHookInput(bytes) {
    const text = utf8OrNull(bytes);
    return text === null ? undefined : parsedJson(text);
}
function guarded(input, projectDir, now) {
    const call = bashCallOf(input);
    if (call === null)
        return failed(MALFORMED_INPUT);
    if (call.agentType === RETRO_AGENT) {
        return retroMayRun(call.command, SCRIPTS_DIR) ? UNTOUCHED : denied(RETRO_REASON);
    }
    const role = flowAgentRole(call.agentId, call.agentType, rosterRoles());
    if (role === null)
        return UNTOUCHED;
    const ruling = rulingOf(call.command);
    if (ruling.kind === "none")
        return UNTOUCHED;
    try {
        return answered({ call, role, ruling }, projectDir, now);
    }
    catch (error) {
        if (!(error instanceof RecordRefused) && !isSystemError(error))
            throw error;
        return denied(reasonFor(ruling, false));
    }
}
function answered(ruled, projectDir, now) {
    const flow = flowRunningIn(realpathSync(projectDir), ruled.call.sessionId);
    if (flow.kind === "none")
        return UNTOUCHED;
    if (flow.kind === "unreadable" || ruled.ruling.kind !== "defer") {
        return denied(reasonFor(ruled.ruling, false));
    }
    record(flow.flowDir, ruled, now);
    return denied(reasonFor(ruled.ruling, true));
}
function bashCallOf(input) {
    const fields = fieldsOf(input);
    const command = fieldsOf(fields?.tool_input)?.command;
    if (fields === null || typeof command !== "string")
        return null;
    return {
        command,
        agentId: fields.agent_id,
        agentType: fields.agent_type,
        sessionId: fields.session_id,
        cwd: fields.cwd,
    };
}
function failed(code) {
    return { out: "", err: `${FAILURE_PREFIX}${code}\n` };
}
function flowRunningIn(realProjectDir, sessionId) {
    const root = flowDocsHolder(realProjectDir);
    if (root === null)
        return NO_FLOW;
    const docsDir = join(root, AGENT_DOCS);
    const { flows, failureCodes, corrupt } = flowMarkers(docsDir);
    const newest = newestOf(flows.filter(({ marker }) => isRunningFor(marker, root, sessionId)));
    if (newest !== null)
        return { kind: "running", flowDir: join(docsDir, newest.flowDir) };
    return failureCodes.length === 0 && corrupt === 0 ? NO_FLOW : { kind: "unreadable" };
}
function flowDocsHolder(realDir) {
    let dir = realDir;
    for (;;) {
        if (lstatSync(join(dir, AGENT_DOCS), { throwIfNoEntry: false }) !== undefined)
            return dir;
        const parent = dirname(dir);
        if (parent === dir)
            return null;
        dir = parent;
    }
}
function isRunningFor(marker, root, sessionId) {
    if (marker.root !== root || marker.wakeAt !== null)
        return false;
    return marker.sessionId === null || marker.sessionId === sessionId;
}
function newestOf(flows) {
    return flows.reduce((newest, flow) => (newest === null || flow.marker.since > newest.marker.since ? flow : newest), null);
}
function record(flowDir, { call, role }, now) {
    if (typeof call.cwd !== "string" || !isAbsolute(call.cwd)) {
        throw new RecordRefused(NO_WORKING_DIRECTORY);
    }
    recordDeferred(flowDir, {
        command: call.command,
        cwd: realpathSync(call.cwd),
        role,
        workOrder: workOrderIn(call.command),
        at: Math.floor(now.getTime() / MS_PER_SECOND),
    });
}
function denied(reason) {
    const decision = {
        hookSpecificOutput: {
            hookEventName: HOOK_EVENT,
            permissionDecision: "deny",
            permissionDecisionReason: reason,
        },
    };
    return { out: `${JSON.stringify(decision)}\n`, err: "" };
}
