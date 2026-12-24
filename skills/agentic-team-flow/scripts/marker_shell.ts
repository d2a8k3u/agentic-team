import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readSmallFile } from "./atomic_file.ts";
import { isSystemError } from "./paths.ts";
import { MARKER_MAX_BYTES, parseMarker } from "./tick_core.ts";
import { FLOW_DIR_PATTERN, type FlowMarker } from "./wake_core.ts";

const MARKER_FILE = "flow-active";
const ABSENT_CODE = "ENOENT";

export interface MarkerSighting {
  readonly flows: readonly FlowMarker[];
  readonly failureCodes: readonly string[];
  readonly corrupt: number;
}

const NO_MARKER: MarkerSighting = { flows: [], failureCodes: [], corrupt: 0 };

function markerIn(docsDir: string, dir: string): MarkerSighting {
  const file = readSmallFile(join(docsDir, dir, MARKER_FILE), MARKER_MAX_BYTES);
  if (file.kind === "absent") return NO_MARKER;
  if (file.kind === "refused") return { ...NO_MARKER, failureCodes: [file.code] };
  const marker = parseMarker(file.bytes.toString("utf8"));
  if (marker === null) return { ...NO_MARKER, corrupt: 1 };
  return { ...NO_MARKER, flows: [{ marker, flowDir: dir }] };
}

export function flowMarkers(docsDir: string): MarkerSighting {
  let names: readonly string[];
  try {
    names = readdirSync(docsDir);
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    if (error.code === ABSENT_CODE) return NO_MARKER;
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
