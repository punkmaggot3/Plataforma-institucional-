export type ImprovementBlockType = 'heading' | 'paragraph' | 'bullets' | 'numbered' | 'image';

export interface ImprovementBlock {
  id: string;
  type: ImprovementBlockType;
  content?: string;
  items?: string[];
  imageDataUrl?: string;
  caption?: string;
}

export interface ContextImage {
  id: string;
  dataUrl: string;
  caption?: string;
}

export interface RecoveryMoment {
  label: string;
  date: string;
  note?: string;
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_PDF_DATA_URL_RE = /^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/i;

// ~2 MB decoded image encoded in base64
export const MAX_IMAGE_DATA_URL_LEN = 3_000_000;
// ~7.5 MB decoded PDF encoded in base64
export const MAX_PDF_DATA_URL_LEN = 11_000_000;

export function isSafeImageDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > MAX_IMAGE_DATA_URL_LEN) return false;
  return SAFE_IMAGE_DATA_URL_RE.test(trimmed);
}

export function isNonEmptySafeImage(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && isSafeImageDataUrl(value);
}

export function isSafePdfDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > MAX_PDF_DATA_URL_LEN) return false;
  return SAFE_PDF_DATA_URL_RE.test(trimmed);
}

export function verifyPdfMagicBytes(dataUrl: string): boolean {
  if (!dataUrl) return true;
  if (!SAFE_PDF_DATA_URL_RE.test(dataUrl)) return false;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return false;
  const b64Head = dataUrl.slice(commaIdx + 1, commaIdx + 17);
  try {
    // Check base64 prefix without Node-only globals so module works in browser & server
    const decoded =
      typeof atob === 'function'
        ? atob(b64Head)
        : Buffer.from(b64Head, 'base64').toString('latin1');
    return decoded.startsWith('%PDF-');
  } catch {
    return false;
  }
}

export function isSafeAttachmentDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (SAFE_IMAGE_DATA_URL_RE.test(trimmed) && trimmed.length <= MAX_IMAGE_DATA_URL_LEN) {
    return true;
  }
  if (SAFE_PDF_DATA_URL_RE.test(trimmed) && trimmed.length <= MAX_PDF_DATA_URL_LEN) {
    return verifyPdfMagicBytes(trimmed);
  }
  return false;
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
