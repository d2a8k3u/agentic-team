import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readSmallFile } from "./atomic_file.js";
import { isSystemError } from "./paths.js";
import { MARKER_MAX_BYTES, parseMarker } from "./tick_core.js";
import { FLOW_DIR_PATTERN } from "./wake_core.js";
const MARKER_FILE = "flow-active";
const ABSENT_CODE = "ENOENT";
const NO_MARKER = { flows: [], failureCodes: [], corrupt: 0 };
function markerIn(docsDir, dir) {
    const file = readSmallFile(join(docsDir, dir, MARKER_FILE), MARKER_MAX_BYTES);
    if (file.kind === "absent")
        return NO_MARKER;
    if (file.kind === "refused")
        return { ...NO_MARKER, failureCodes: [file.code] };
    const marker = parseMarker(file.bytes.toString("utf8"));
    if (marker === null)
        return { ...NO_MARKER, corrupt: 1 };
    return { ...NO_MARKER, flows: [{ marker, flowDir: dir }] };
}
export function flowMarkers(docsDir) {
    let names;
    try {
        names = readdirSync(docsDir);
    }
    catch (error) {
        if (!isSystemError(error) || error.code === undefined)
            throw error;
        if (error.code === ABSENT_CODE)
            return NO_MARKER;
        return { ...NO_MARKER, failureCodes: [error.code] };
    }
    const flowDirs = names.filter((name) => FLOW_DIR_PATTERN.test(name)).sort();
    const sightings = flowDirs.map((dir) => markerIn(docsDir, dir));
    return {
        flows: sightings.flatMap(({ flows }) => flows),
        failureCodes: sightings.flatMap(({ failureCodes }) => failureCodes),
        corrupt: sightings.reduce((count, { corrupt }) => count + corrupt, 0),
    };
}
