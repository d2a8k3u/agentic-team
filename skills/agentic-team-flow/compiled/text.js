export function decodeUtf8(bytes, bom) {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: bom === "keep" }).decode(bytes);
}
export function utf8OrNull(bytes) {
    try {
        return decodeUtf8(bytes, "keep");
    }
    catch (error) {
        if (error instanceof TypeError)
            return null;
        throw error;
    }
}
export function codePointLength(text) {
    return Array.from(text).length;
}
