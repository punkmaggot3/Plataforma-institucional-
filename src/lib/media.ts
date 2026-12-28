import { MAX_IMAGE_DATA_URL_LEN, MAX_PDF_DATA_URL_LEN } from '../shared/media.ts';

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No fue posible leer el archivo seleccionado.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('El archivo no es una imagen válida.'));
    img.src = src;
  });
}

/**
 * Reads an image file (PNG/JPG/WebP/GIF), resizes down to maxWidth preserving aspect ratio,
 * and compresses as JPEG (or keeps PNG/GIF if small and transparent) to stay well under DB/payload caps.
 */
export async function compressImageFileToDataUrl(
  file: File,
  maxWidth = 1200,
  quality = 0.82
): Promise<string> {
  if (!ALLOWED_IMAGE_MIMES.has(file.type.toLowerCase())) {
    throw new Error('Solo se permiten imágenes PNG, JPG, WebP o GIF (no se permite SVG por seguridad).');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('La imagen supera el tamaño máximo permitido (12 MB antes de optimización).');
  }

  const rawDataUrl = await readFileAsDataUrl(file);

  // Keep small animated GIFs or already-compact PNGs intact
  if (file.type.toLowerCase() === 'image/gif' && rawDataUrl.length <= MAX_IMAGE_DATA_URL_LEN) {
    return rawDataUrl;
  }

  const img = await loadImageElement(rawDataUrl);
  const scale = img.width > maxWidth ? maxWidth / img.width : 1;
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));

  // If image is already compact and within dimensions, return directly
  if (scale === 1 && rawDataUrl.length <= 450_000) {
    return rawDataUrl;
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (rawDataUrl.length <= MAX_IMAGE_DATA_URL_LEN) return rawDataUrl;
    throw new Error('No fue posible procesar la imagen en el navegador.');
  }

  // White background for JPEG conversion of transparent images
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let compressed = canvas.toDataURL('image/jpeg', quality);
  if (compressed.length > MAX_IMAGE_DATA_URL_LEN) {
    compressed = canvas.toDataURL('image/jpeg', 0.65);
  }
  if (compressed.length > MAX_IMAGE_DATA_URL_LEN) {
    throw new Error('Incluso comprimida, la imagen supera el tamaño máximo permitido (~2 MB).');
  }
  return compressed;
}

/**
 * Reads a PDF file and returns a validated `data:application/pdf;base64,...` string.
 */
export async function readPdfFileToDataUrl(file: File): Promise<{ dataUrl: string; filename: string }> {
  const isPdfType = file.type.toLowerCase() === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdfType) {
    throw new Error('Solo se permiten archivos en formato PDF (.pdf).');
  }
  if (file.size > 7 * 1024 * 1024) {
    throw new Error('El archivo PDF supera el límite máximo permitido de 7 MB.');
  }
  const dataUrl = await readFileAsDataUrl(file);
  if (!dataUrl.startsWith('data:application/pdf;base64,')) {
    throw new Error('El archivo seleccionado no es un PDF válido.');
  }
  if (dataUrl.length > MAX_PDF_DATA_URL_LEN) {
    throw new Error('El PDF codificado supera el límite máximo permitido.');
  }
  // Quick magic bytes check in browser
  const head = dataUrl.slice(dataUrl.indexOf(',') + 1, dataUrl.indexOf(',') + 17);
  try {
    if (!atob(head).startsWith('%PDF-')) {
      throw new Error('El archivo no contiene una cabecera PDF válida.');
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('cabecera PDF')) throw e;
    throw new Error('No fue posible validar el archivo PDF.');
  }
  return { dataUrl, filename: file.name || 'documento.pdf' };
}

/**
 * Accepts either a PDF or an allowed raster image and returns a safe data URL + filename.
 */
export async function readAttachmentFileToDataUrl(file: File): Promise<{ dataUrl: string; filename: string; kind: 'pdf' | 'image' }> {
  const isPdf = file.type.toLowerCase() === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    const res = await readPdfFileToDataUrl(file);
    return { ...res, kind: 'pdf' };
  }
  const imgUrl = await compressImageFileToDataUrl(file, 1200, 0.8);
  return { dataUrl: imgUrl, filename: file.name || 'evidencia.jpg', kind: 'image' };
}

/**
 * Downloads a data URL file cleanly without using window.open.
 */
export function triggerDataUrlDownload(dataUrl: string, filename: string): void {
  const safeUrl = String(dataUrl || '');
  if (!safeUrl.startsWith('data:application/pdf;base64,') && !safeUrl.startsWith('data:image/')) {
    return;
  }
  const a = document.createElement('a');
  a.href = safeUrl;
  a.download = filename || 'archivo';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Loads an image from a same-origin URL (e.g. institutional logo) into a base64 data URL for jsPDF.
 */
export async function fetchUrlAsDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}
