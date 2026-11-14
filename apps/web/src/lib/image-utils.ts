/**
 * Client-side image processing utilities.
 * All operations run in the browser via Canvas API — no server required.
 */

export interface ProcessImageOptions {
  /** Max width in pixels. Defaults to 1200. */
  maxWidth?: number;
  /** Max height in pixels. Defaults to 1200. */
  maxHeight?: number;
  /** Output format. Defaults to 'webp'. Use 'png' when transparency is needed. */
  format?: 'webp' | 'png' | 'jpeg';
  /** Quality 0–1 for webp/jpeg. Defaults to 0.88. */
  quality?: number;
  /** Remove white/light background and output as PNG with transparency. */
  removeBackground?: boolean;
  /** Tolerance 0–255 for background removal. Defaults to 30. */
  bgTolerance?: number;
}

/**
 * Load a File into an HTMLImageElement.
 */
function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image'));
    };
    img.src = url;
  });
}

/**
 * Remove near-white background pixels → transparent.
 * Samples the 4 corners to detect background colour, then flood-clears similar pixels.
 */
function removeWhiteBackground(ctx: CanvasRenderingContext2D, w: number, h: number, tolerance: number): void {
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;

  // Sample background colour from corners (pick lightest)
  const corners = [
    [0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1],
  ] as const;

  let bgR = 255, bgG = 255, bgB = 255;
  for (const [cx, cy] of corners) {
    const i = (cy * w + cx) * 4;
    const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    // Use the corner that is lightest
    if (r + g + b > bgR + bgG + bgB) { bgR = r; bgG = g; bgB = b; }
  }

  // Make pixels similar to background transparent
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    const dist = Math.sqrt(
      Math.pow(r - bgR, 2) + Math.pow(g - bgG, 2) + Math.pow(b - bgB, 2),
    );
    if (dist < tolerance) {
      px[i + 3] = 0; // transparent
    }
  }

  ctx.putImageData(data, 0, 0);
}

/**
 * Process an image file: resize, optionally remove background, encode.
 * Returns a data URL string.
 */
export async function processImage(file: File, options: ProcessImageOptions = {}): Promise<string> {
  const {
    maxWidth = 1200,
    maxHeight = 1200,
    format = 'webp',
    quality = 0.88,
    removeBackground = false,
    bgTolerance = 30,
  } = options;

  const img = await loadImage(file);

  // Compute scaled dimensions preserving aspect ratio
  let { naturalWidth: sw, naturalHeight: sh } = img;
  if (sw > maxWidth || sh > maxHeight) {
    const ratio = Math.min(maxWidth / sw, maxHeight / sh);
    sw = Math.round(sw * ratio);
    sh = Math.round(sh * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d')!;

  // Fill white background only for non-transparent formats
  if (format !== 'png' && !removeBackground) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sw, sh);
  }

  ctx.drawImage(img, 0, 0, sw, sh);

  if (removeBackground) {
    removeWhiteBackground(ctx, sw, sh, bgTolerance);
  }

  const mime = format === 'jpeg' ? 'image/jpeg' : format === 'png' ? 'image/png' : 'image/webp';
  const q = format === 'png' ? undefined : quality;
  return canvas.toDataURL(mime, q);
}

/**
 * Process a logo: resize to 400×200, convert to WebP.
 */
export function processLogo(file: File): Promise<string> {
  return processImage(file, { maxWidth: 400, maxHeight: 200, format: 'webp', quality: 0.9 });
}

/**
 * Process a stamp/seal: resize to 400×400, remove background, output PNG.
 */
export function processStamp(file: File): Promise<string> {
  return processImage(file, {
    maxWidth: 400,
    maxHeight: 400,
    format: 'png',
    removeBackground: true,
    bgTolerance: 35,
  });
}

/**
 * Process an avatar: crop to square, resize to 256×256, convert to WebP.
 */
export async function processAvatar(file: File): Promise<string> {
  const img = await loadImage(file);
  const size = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - size) / 2;
  const sy = (img.naturalHeight - size) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 256, 256);
  ctx.drawImage(img, sx, sy, size, size, 0, 0, 256, 256);
  return canvas.toDataURL('image/webp', 0.88);
}
