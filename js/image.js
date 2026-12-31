const MAX_INPUT_BYTES = 35 * 1024 * 1024;
const SKIP_COMPRESS_BYTES = 600 * 1024;
const DEFAULT_MAX_EDGE = 2048;
const DEFAULT_QUALITY = 0.85;
const MAX_PIXEL_COUNT = 64_000_000;

const IMAGE_EXT_REGEX =
  /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/i;
const WEB_SAFE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export class ImageProcessError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "ImageProcessError";
    this.cause = cause;
  }
}

export function validateImageFile(file) {
  if (!file) {
    throw new ImageProcessError("No image file was provided.");
  }

  const mime = (file.type || "").toLowerCase();
  const hasImageMime = mime.startsWith("image/");
  const hasImageExt =
    typeof file.name === "string" && IMAGE_EXT_REGEX.test(file.name);

  if (!hasImageMime && !hasImageExt) {
    throw new ImageProcessError("Please choose an image file (JPG, PNG, or WebP).");
  }

  if (file.size === 0) {
    throw new ImageProcessError("That image file appears to be empty.");
  }

  if (file.size > MAX_INPUT_BYTES) {
    throw new ImageProcessError("Image is too large (max 35 MB).");
  }
}

async function decodeImageSource(file) {
  if (typeof window.createImageBitmap === "function") {
    try {
      const bitmap = await window.createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement below.
    }
  }

  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = tempUrl;
    });

    if (typeof img.decode === "function") {
      try {
        await img.decode();
      } catch {
        // Already loaded via onload; safe to continue.
      }
    }

    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(tempUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(tempUrl);
    const isHeic =
      /heic|heif/i.test(file.type || "") ||
      /\.hei[cf]$/i.test(file.name || "");
    if (isHeic) {
      throw new ImageProcessError(
        "This browser cannot decode HEIC photos directly. Try saving or exporting it as JPG or PNG.",
        error
      );
    }
    throw new ImageProcessError(
      "Could not read that image. Please try another JPG, PNG, or WebP file.",
      error
    );
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

async function encodeCanvas(canvas, sourceType, quality) {
  // Attempt WebP first for best text sharpness per byte.
  const webpBlob = await canvasToBlob(canvas, "image/webp", quality);
  if (webpBlob && webpBlob.type === "image/webp") {
    return webpBlob;
  }

  // Fallback to JPEG (with clean white background if source might have transparency).
  if (sourceType === "image/png" || sourceType === "image/webp") {
    const jpgCanvas = document.createElement("canvas");
    jpgCanvas.width = canvas.width;
    jpgCanvas.height = canvas.height;
    const jpgCtx = jpgCanvas.getContext("2d");
    if (jpgCtx) {
      jpgCtx.fillStyle = "#ffffff";
      jpgCtx.fillRect(0, 0, jpgCanvas.width, jpgCanvas.height);
      jpgCtx.drawImage(canvas, 0, 0);
      const jpgBlob = await canvasToBlob(jpgCanvas, "image/jpeg", quality);
      jpgCanvas.width = 0;
      jpgCanvas.height = 0;
      if (jpgBlob) return jpgBlob;
    }
  }

  return canvasToBlob(canvas, "image/jpeg", quality);
}

/**
 * Validates, fixes EXIF orientation, and smartly optimizes an image Blob.
 * Keeps compact crisp screenshots untouched.
 */
export async function processImage(file, options = {}) {
  const {
    maxEdge = DEFAULT_MAX_EDGE,
    quality = DEFAULT_QUALITY,
    forceCompress = false,
  } = options;

  validateImageFile(file);

  const decoded = await decodeImageSource(file);
  try {
    const { source, width, height } = decoded;
    if (!width || !height) {
      throw new ImageProcessError("Invalid image dimensions.");
    }
    if (width * height > MAX_PIXEL_COUNT) {
      throw new ImageProcessError("Image resolution is too large to process safely.");
    }

    const longEdge = Math.max(width, height);
    const mime = (file.type || "").toLowerCase();

    // Preserve small crisp screenshots/photos verbatim without re-encoding loss.
    if (
      !forceCompress &&
      WEB_SAFE_TYPES.has(mime) &&
      file.size <= SKIP_COMPRESS_BYTES &&
      longEdge <= maxEdge
    ) {
      return {
        blob: file,
        mimeType: mime,
        width,
        height,
        originalSize: file.size,
        storedSize: file.size,
        fileName: file.name || "daily-plan",
        compressed: false,
      };
    }

    const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d", { alpha: true });

    if (!ctx) {
      throw new ImageProcessError("Browser canvas is unavailable to process the photo.");
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

    const encoded = await encodeCanvas(canvas, mime, quality);
    canvas.width = 0;
    canvas.height = 0;

    if (!encoded) {
      throw new ImageProcessError("Could not optimize the image.");
    }

    // Keep original if encoding did not shrink size and dimensions stayed identical.
    if (
      !forceCompress &&
      scale === 1 &&
      WEB_SAFE_TYPES.has(mime) &&
      encoded.size >= file.size
    ) {
      return {
        blob: file,
        mimeType: mime,
        width,
        height,
        originalSize: file.size,
        storedSize: file.size,
        fileName: file.name || "daily-plan",
        compressed: false,
      };
    }

    return {
      blob: encoded,
      mimeType: encoded.type || "image/webp",
      width: targetWidth,
      height: targetHeight,
      originalSize: file.size,
      storedSize: encoded.size,
      fileName: file.name || "daily-plan",
      compressed: encoded.size < file.size || scale < 1,
    };
  } finally {
    decoded.cleanup();
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMimeLabel(mimeType) {
  if (!mimeType) return "Image";
  const part = mimeType.split("/")[1] || mimeType;
  if (part === "jpeg") return "JPEG";
  if (part === "svg+xml") return "SVG";
  return part.toUpperCase();
}
