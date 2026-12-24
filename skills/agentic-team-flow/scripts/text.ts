export function decodeUtf8(bytes: Uint8Array, bom: "keep" | "strip"): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: bom === "keep" }).decode(bytes);
}

export function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return decodeUtf8(bytes, "keep");
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}
