export const DEFAULT_MAX_DIMENSION = 1024;
export const DEFAULT_MAX_BYTES = 85 * 1024; // ~85 KB target
export const HARD_MAX_IMAGE_BYTES = 250 * 1024; // Safe Firestore document cap

const QUALITY_STEPS = [0.78, 0.68, 0.58, 0.48, 0.38] as const;

export interface CompressedImageResult {
  dataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  exceedsCap: boolean;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const base64 = dataUrl.slice(commaIdx + 1);
  let padding = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode selected image.'));
    };
    img.src = objectUrl;
  });
}

function supportsWebpExport(canvas: HTMLCanvasElement): boolean {
  try {
    return canvas.toDataURL('image/webp', 0.78).startsWith('data:image/webp');
  } catch {
    return false;
  }
}

function encodeCanvasAt(
  img: HTMLImageElement,
  width: number,
  height: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is not available.');
  }
  if (mimeType === 'image/jpeg') {
    // Fill transparent areas with white before JPEG encoding
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL(mimeType, quality);
}

function scaleDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxDimension: number
): { width: number; height: number } {
  const safeW = Math.max(1, naturalWidth);
  const safeH = Math.max(1, naturalHeight);
  const maxSide = Math.max(safeW, safeH);
  if (maxSide <= maxDimension) {
    return { width: safeW, height: safeH };
  }
  const ratio = maxDimension / maxSide;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
  };
}

/**
 * Compresses an image file client-side using HTML5 <canvas>.
 * Exports WebP when supported (JPEG fallback), stepping quality down from 0.78 to 0.38
 * until the decoded payload fits under `maxBytes` (default ~85 KB).
 */
export async function compressImage(
  file: File,
  maxDimension = DEFAULT_MAX_DIMENSION,
  maxBytes = DEFAULT_MAX_BYTES
): Promise<CompressedImageResult> {
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error('Please select a valid image file.');
  }

  const img = await loadHtmlImage(file);
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 4;
  probeCanvas.height = 4;
  const mimeType: 'image/webp' | 'image/jpeg' = supportsWebpExport(probeCanvas)
    ? 'image/webp'
    : 'image/jpeg';

  let { width, height } = scaleDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, maxDimension);
  let bestUrl = '';
  let bestBytes = Number.POSITIVE_INFINITY;

  for (const quality of QUALITY_STEPS) {
    const candidate = encodeCanvasAt(img, width, height, mimeType, quality);
    const bytes = estimateDataUrlBytes(candidate);
    if (bytes < bestBytes) {
      bestUrl = candidate;
      bestBytes = bytes;
    }
    if (bytes <= maxBytes) {
      break;
    }
  }

  // If still above maxBytes and dimensions can safely step down once more, retry slightly smaller
  if (bestBytes > maxBytes && Math.max(width, height) > 560) {
    const smallerMax = Math.max(480, Math.round(Math.max(width, height) * 0.7));
    const smaller = scaleDimensions(width, height, smallerMax);
    width = smaller.width;
    height = smaller.height;
    for (const quality of [0.58, 0.48, 0.38]) {
      const candidate = encodeCanvasAt(img, width, height, mimeType, quality);
      const bytes = estimateDataUrlBytes(candidate);
      if (bytes < bestBytes) {
        bestUrl = candidate;
        bestBytes = bytes;
      }
      if (bytes <= maxBytes) {
        break;
      }
    }
  }

  return {
    dataUrl: bestUrl,
    mimeType,
    originalBytes: file.size,
    compressedBytes: bestBytes,
    width,
    height,
    exceedsCap: bestBytes > HARD_MAX_IMAGE_BYTES,
  };
}
