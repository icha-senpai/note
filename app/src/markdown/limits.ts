export const MARKDOWN_DOCUMENT_BYTES = 16 * 1024 * 1024;
export const MARKDOWN_RENDER_BYTES = 256 * 1024;
export const MARKDOWN_RECOVERY_BYTES = 16 * 1024 * 1024;
export const markdownByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;
