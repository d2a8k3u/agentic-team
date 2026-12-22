export function decodeUtf8(bytes: Uint8Array, bom: "keep" | "strip"): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: bom === "keep" }).decode(bytes);
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}
