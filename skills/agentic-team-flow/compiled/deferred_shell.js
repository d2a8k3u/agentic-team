import { lstatSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.js";
import { CLAIMED_NAME_PATTERN, CLAIMED_READ_CAP, CORRUPT_CODE, deferredLines, isRecordable, KEY_PATTERN, PENDING_NAME_PATTERN, PENDING_READ_CAP, parseRecord, RECORD_CAP, RecordRefused, recordKey, serializedRecord, unreadableStoreLines, WORK_ORDER_PATTERN, withBookClaims, withoutSettled, } from "./deferred_core.js";
import { folderKind, IGNORE_NAME, ignoreEverything, makeFolder } from "./own_folder.js";
import { isSystemError } from "./paths.js";
import { rosterRoles } from "./roster.js";
import { decodeUtf8 } from "./text.js";
const STORE_NAME = "deferred";
const CLAIMED_DIR_NAME = "ran";
const RECORD_SUFFIX = ".json";
const RECORD_MAX_BYTES = 64 * 1_024;
const NOT_DIRECTORY_CODE = "not-directory";
const TOO_MANY_CODE = "too-many";
const UNKNOWN_CODE = "unknown";
const ABSENT_CODE = "ENOENT";
const NOT_RECORDABLE = "not recordable";
const STORE_FULL = "store full";
export class StoreUnreadable extends Error {
    code;
    constructor(code) {
        super(`deferred store unreadable (${code})`);
        this.name = "StoreUnreadable";
        this.code = code;
    }
}
export function recordDeferred(flowDir, record) {
    if (!isRecordable(record, rosterRoles()))
        throw new RecordRefused(NOT_RECORDABLE);
    const name = `${recordKey(record.command, record.cwd)}${RECORD_SUFFIX}`;
    try {
        storeAccess(() => {
            const store = usableStore(flowDir);
            const held = readdirSync(store).filter((other) => PENDING_NAME_PATTERN.test(other));
            if (held.length >= RECORD_CAP && !held.includes(name))
                throw new RecordRefused(STORE_FULL);
            replaceFile(join(store, name), serializedRecord(record));
        });
    }
    catch (error) {
        if (error instanceof StoreUnreadable)
            throw new RecordRefused(`store refused (${error.code})`);
        throw error;
    }
}
function storeAccess(work) {
    try {
        return work();
    }
    catch (error) {
        if (isSystemError(error))
            throw new StoreUnreadable(error.code ?? UNKNOWN_CODE);
        throw error;
    }
}
function usableStore(flowDir) {
    const store = join(flowDir, STORE_NAME);
    for (const folder of [store, join(store, CLAIMED_DIR_NAME)]) {
        if (folderKind(folder) === "absent")
            makeFolder(folder);
        if (folderKind(folder) !== "directory")
            throw new StoreUnreadable(NOT_DIRECTORY_CODE);
    }
    ignoreEverything(store);
    return store;
}
export function readDeferred(flowDir) {
    const store = join(flowDir, STORE_NAME);
    const listing = storeAccess(() => storeListing(store));
    if (listing === null)
        return [];
    const roles = rosterRoles();
    const pending = listing.pendingKeys.flatMap((key) => {
        const stored = storedRecord(store, key, roles);
        return stored === null ? [] : [stored];
    });
    const foreign = listing.foreign > 0 ? [{ kind: "foreign", count: listing.foreign }] : [];
    return [...pending, ...listing.claimed, ...foreign];
}
function storeListing(store) {
    const kind = folderKind(store);
    if (kind === "absent")
        return null;
    if (kind !== "directory")
        throw new StoreUnreadable(NOT_DIRECTORY_CODE);
    const pendingKeys = [];
    let foreign = 0;
    for (const name of readdirSync(store)) {
        if (name === IGNORE_NAME || name === CLAIMED_DIR_NAME)
            continue;
        const key = PENDING_NAME_PATTERN.exec(name)?.groups?.key;
        if (key === undefined)
            foreign += 1;
        else
            pendingKeys.push(key);
        if (pendingKeys.length > PENDING_READ_CAP)
            throw new StoreUnreadable(TOO_MANY_CODE);
    }
    const claims = claimListing(join(store, CLAIMED_DIR_NAME));
    return { pendingKeys, claimed: claims.claimed, foreign: foreign + claims.foreign };
}
function claimListing(folder) {
    const kind = folderKind(folder);
    if (kind === "absent")
        return { claimed: [], foreign: 0 };
    if (kind !== "directory")
        throw new StoreUnreadable(NOT_DIRECTORY_CODE);
    const claimed = [];
    let foreign = 0;
    for (const name of readdirSync(folder)) {
        const groups = CLAIMED_NAME_PATTERN.exec(name)?.groups;
        if (groups?.key === undefined || groups.gate === undefined)
            foreign += 1;
        else
            claimed.push({ kind: "claimed", key: groups.key, gate: groups.gate });
    }
    return { claimed, foreign };
}
export function readUnsettled(flowDir, entries) {
    const unsettled = withoutSettled(readDeferred(flowDir), entries);
    const claimedCount = unsettled.filter((record) => record.kind === "claimed").length;
    if (claimedCount > CLAIMED_READ_CAP)
        throw new StoreUnreadable(TOO_MANY_CODE);
    return unsettled;
}
function storedRecord(store, key, roles) {
    const file = readSmallFile(join(store, `${key}${RECORD_SUFFIX}`), RECORD_MAX_BYTES);
    if (file.kind === "absent")
        return null;
    if (file.kind === "refused")
        return { kind: "unreadable", key, code: file.code };
    const text = decodedText(file.bytes);
    const record = text === null ? null : parseRecord(key, text, roles);
    return record === null
        ? { kind: "unreadable", key, code: CORRUPT_CODE }
        : { kind: "pending", key, record };
}
function decodedText(bytes) {
    try {
        return decodeUtf8(bytes, "keep");
    }
    catch (error) {
        if (error instanceof TypeError)
            return null;
        throw error;
    }
}
export function claimRecord(flowDir, gate, key) {
    if (!WORK_ORDER_PATTERN.test(gate) || !KEY_PATTERN.test(key)) {
        throw new RangeError("claim needs a WO-n gate and a record key");
    }
    return storeAccess(() => {
        const store = usableStore(flowDir);
        const claim = join(store, CLAIMED_DIR_NAME, `${gate}-${key}${RECORD_SUFFIX}`);
        if (lstatSync(claim, { throwIfNoEntry: false }) !== undefined)
            return false;
        return renamedOnce(join(store, `${key}${RECORD_SUFFIX}`), claim);
    });
}
function renamedOnce(from, to) {
    try {
        renameSync(from, to);
        return true;
    }
    catch (error) {
        if (isSystemError(error) && error.code === ABSENT_CODE)
            return false;
        throw error;
    }
}
export function runDirectory(path) {
    try {
        if (!statSync(path).isDirectory())
            return "absent";
        return realpathSync(path) === path ? "real" : "linked";
    }
    catch (error) {
        if (isSystemError(error))
            return "absent";
        throw error;
    }
}
export function deferredGateLines(flowDir, entries) {
    try {
        return deferredLines(withBookClaims(readUnsettled(flowDir, entries), entries));
    }
    catch (error) {
        if (!(error instanceof StoreUnreadable))
            throw error;
        return unreadableStoreLines(error.code, entries);
    }
}
