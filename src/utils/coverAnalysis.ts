import { config } from "../config";

export interface CoverAnalysisResult {
  spineColor: string;
  labelColor: string;
  hue: number;
  detailBg: string;
  detailTitle: string;
  detailBtn: string;
  detailGhost: string;
  croppedSquareUrl?: string;
}

const STORAGE_VERSION = "v3";
function getStorageKey(videoId: string): string {
  return `iwashere_cover_color_${STORAGE_VERSION}_${config.activePlaylist}_${videoId}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (x: number) =>
    Math.round(255 * x)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`.toUpperCase();
}

export function computeDetailTokensFromHex(hex: string) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 40;
  const g = parseInt(clean.slice(2, 4), 16) || 90;
  const b = parseInt(clean.slice(4, 6), 16) || 85;
  const [h, s] = rgbToHsl(r, g, b);
  const tintSat = Math.max(14, Math.min(24, s > 8 ? 19 : 10));
  return {
    hue: h,
    detailBg: `hsl(${h}, ${tintSat}%, 93.5%)`,
    detailTitle: `hsl(${h}, ${Math.min(36, tintSat + 10)}%, 14%)`,
    detailBtn: `hsl(${h}, ${Math.min(42, tintSat + 14)}%, 28%)`,
    detailGhost: `hsla(${h}, ${tintSat}%, 78%, 0.45)`,
  };
}

export async function analyzeAndCropCover(
  videoId: string,
  coverUrl: string
): Promise<CoverAnalysisResult> {
  // Check localStorage cache first for color metadata
  let cachedColors: { spineColor: string; labelColor: string } | null = null;
  try {
    const raw = localStorage.getItem(getStorageKey(videoId));
    if (raw) {
      cachedColors = JSON.parse(raw);
    }
  } catch {
    // ignore storage errors
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const proxyUrl = `/api/cover?url=${encodeURIComponent(coverUrl)}`;

    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;

        // Detect top & bottom black letterbox bars on 16:9 thumbnails
        const probeCanvas = document.createElement("canvas");
        probeCanvas.width = w;
        probeCanvas.height = h;
        const pCtx = probeCanvas.getContext("2d");
        if (!pCtx) throw new Error("No 2d context");
        pCtx.drawImage(img, 0, 0);

        const imgData = pCtx.getImageData(0, 0, w, h).data;
        const isRowBlack = (y: number) => {
          let sum = 0;
          let count = 0;
          const step = Math.max(4, Math.floor(w / 32));
          for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x += step) {
            const idx = (y * w + x) * 4;
            const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
            sum += lum;
            count++;
          }
          return count > 0 && sum / count < 20;
        };

        let topCrop = 0;
        while (topCrop < h * 0.28 && isRowBlack(topCrop)) {
          topCrop++;
        }
        let bottomCrop = h - 1;
        while (bottomCrop > h * 0.72 && isRowBlack(bottomCrop)) {
          bottomCrop--;
        }

        const activeH = Math.max(32, bottomCrop - topCrop + 1);
        const squareSize = Math.min(w, activeH);
        const sx = Math.floor((w - squareSize) / 2);
        const sy = Math.floor(topCrop + (activeH - squareSize) / 2);

        // Render central 1:1 square
        const outCanvas = document.createElement("canvas");
        const outSize = Math.min(512, squareSize);
        outCanvas.width = outSize;
        outCanvas.height = outSize;
        const outCtx = outCanvas.getContext("2d")!;
        outCtx.drawImage(img, sx, sy, squareSize, squareSize, 0, 0, outSize, outSize);

        let spineColor = cachedColors?.spineColor || "";
        let labelColor = cachedColors?.labelColor || "";

        if (!spineColor || !labelColor) {
          // Sample dominant color from the cropped square
          const sampleSize = 48;
          const sampleCanvas = document.createElement("canvas");
          sampleCanvas.width = sampleSize;
          sampleCanvas.height = sampleSize;
          const sCtx = sampleCanvas.getContext("2d")!;
          sCtx.drawImage(outCanvas, 0, 0, sampleSize, sampleSize);
          const sData = sCtx.getImageData(0, 0, sampleSize, sampleSize).data;

          // Quantize into 12 hue buckets + 1 neutral bucket
          const buckets = Array.from({ length: 13 }, () => ({
            count: 0,
            r: 0,
            g: 0,
            b: 0,
            weight: 0,
          }));

          for (let i = 0; i < sData.length; i += 4) {
            const r = sData[i];
            const g = sData[i + 1];
            const b = sData[i + 2];
            const [hue, sat, light] = rgbToHsl(r, g, b);

            // Avoid extreme pure black/white borders
            if (light < 7 || light > 95) continue;

            const bucketIdx = sat < 14 ? 12 : Math.min(11, Math.floor(hue / 30));
            // Favor mid-lightness & chromatic pixels so covers get rich spine colors
            const weight = sat >= 14 ? 1 + (sat / 100) * 1.6 : 0.45;
            buckets[bucketIdx].count += 1;
            buckets[bucketIdx].weight += weight;
            buckets[bucketIdx].r += r * weight;
            buckets[bucketIdx].g += g * weight;
            buckets[bucketIdx].b += b * weight;
          }

          let bestBucket = buckets[0];
          for (const b of buckets) {
            if (b.weight > bestBucket.weight) {
              bestBucket = b;
            }
          }

          if (bestBucket.weight > 0) {
            const avgR = Math.round(bestBucket.r / bestBucket.weight);
            const avgG = Math.round(bestBucket.g / bestBucket.weight);
            const avgB = Math.round(bestBucket.b / bestBucket.weight);
            const [h, s, l] = rgbToHsl(avgR, avgG, avgB);
            const clampedL = Math.max(16, Math.min(82, l));
            const clampedS = Math.max(12, Math.min(78, s));
            spineColor = hslToHex(h, clampedS, clampedL);
            // Contrasting accent for vinyl center label (mint for teal/cyan covers, high-contrast pastel/accent otherwise)
            if (h >= 145 && h <= 225) {
              labelColor = hslToHex(162, 48, 76); // Mint label (#A3DFC9)
            } else {
              const labelH = (h + 150) % 360;
              const labelL = clampedL > 65 ? 36 : 74;
              labelColor = hslToHex(labelH, Math.max(42, clampedS), labelL);
            }
          } else {
            spineColor = "#2B7A78";
            labelColor = "#A3D9C9";
          }

          try {
            localStorage.setItem(
              getStorageKey(videoId),
              JSON.stringify({ spineColor, labelColor })
            );
          } catch {
            // ignore quota errors
          }
        }

        const detailTokens = computeDetailTokensFromHex(spineColor);
        resolve({
          spineColor,
          labelColor,
          ...detailTokens,
          croppedSquareUrl: outCanvas.toDataURL("image/jpeg", 0.9),
        });
      } catch {
        const fallbackSpine = cachedColors?.spineColor || "#2B7A78";
        const fallbackLabel = cachedColors?.labelColor || "#A3D9C9";
        resolve({
          spineColor: fallbackSpine,
          labelColor: fallbackLabel,
          ...computeDetailTokensFromHex(fallbackSpine),
        });
      }
    };

    img.onerror = () => {
      const fallbackSpine = cachedColors?.spineColor || "#2B7A78";
      const fallbackLabel = cachedColors?.labelColor || "#A3D9C9";
      resolve({
        spineColor: fallbackSpine,
        labelColor: fallbackLabel,
        ...computeDetailTokensFromHex(fallbackSpine),
      });
    };

    img.src = proxyUrl;
  });
}
