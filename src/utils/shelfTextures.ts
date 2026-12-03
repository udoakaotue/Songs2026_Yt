import * as THREE from "three";
import { config, getRankTier } from "../config";
import type { Release } from "../types/release";

const spineTextureCache = new Map<string, THREE.CanvasTexture>();
const backTextureCache = new Map<string, THREE.CanvasTexture>();
const frontTextureCache = new Map<string, THREE.CanvasTexture>();
const vinylTextureCache = new Map<string, THREE.CanvasTexture>();
const labelTextureCache = new Map<string, THREE.CanvasTexture>();
let railTextureSingleton: THREE.CanvasTexture | null = null;
let platterTextureSingleton: THREE.CanvasTexture | null = null;
let vinylBumpTextureSingleton: THREE.CanvasTexture | null = null;

const CANVAS_FONT_STACK =
  'Geist, "Noto Sans JP", "Noto Sans KR", "Noto Sans SC", "Noto Sans Arabic", sans-serif';

let fontEpoch = 0;
let fontLoadStarted = false;
const fontReadyListeners = new Set<() => void>();

export function onCanvasFontsUpdated(cb: () => void): () => void {
  fontReadyListeners.add(cb);
  return () => fontReadyListeners.delete(cb);
}

function triggerAllTextureRegeneration() {
  fontEpoch += 1;
  spineTextureCache.forEach((tex) => {
    const rel = (tex as any).__release as Release | undefined;
    if (rel) getSpineTexture(rel);
  });
  backTextureCache.forEach((tex) => {
    const rel = (tex as any).__release as Release | undefined;
    if (rel) getBackCoverTexture(rel);
  });
  frontTextureCache.forEach((tex) => {
    const drawFn = (tex as any).__redraw as (() => void) | undefined;
    if (drawFn) drawFn();
  });
  vinylTextureCache.forEach((tex) => {
    const rel = (tex as any).__release as Release | undefined;
    if (rel) getVinylTexture(rel);
  });
  labelTextureCache.forEach((tex) => {
    const rel = (tex as any).__release as Release | undefined;
    if (rel) getLabelTexture(rel);
  });
  fontReadyListeners.forEach((cb) => cb());
}

export async function ensureCanvasFontsReady(): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  if (!fontLoadStarted) {
    fontLoadStarted = true;
    try {
      await Promise.allSettled([
        document.fonts.load("700 40px Geist"),
        document.fonts.load("500 22px Geist"),
        document.fonts.load('700 44px "Noto Sans JP"'),
        document.fonts.load('700 44px "Noto Sans KR"'),
        document.fonts.load('700 44px "Noto Sans SC"'),
      ]);
      await document.fonts.ready;
      triggerAllTextureRegeneration();
    } catch {
      // ignore font load errors
    }
    document.fonts.addEventListener?.("loadingdone", () => {
      triggerAllTextureRegeneration();
    });
  } else {
    await document.fonts.ready;
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || "#2B7A78").replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 43;
  const g = parseInt(clean.slice(2, 4), 16) || 122;
  const b = parseInt(clean.slice(4, 6), 16) || 120;
  return [r, g, b];
}

function getRelativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function getContrastRatio(l1: number, l2: number): number {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function getWcagTextPalette(bgHex: string) {
  const bgLum = getRelativeLuminance(bgHex || "#2B7A78");
  const lightLum = getRelativeLuminance("#F7F6F2");
  const darkLum = getRelativeLuminance("#111111");
  const lightRatio = getContrastRatio(bgLum, lightLum);
  const darkRatio = getContrastRatio(bgLum, darkLum);
  const useDark = darkRatio >= lightRatio;
  return {
    useDark,
    textPrimary: useDark ? "#111111" : "#F7F6F2",
    textSecondary: useDark
      ? "rgba(17, 17, 17, 0.78)"
      : "rgba(247, 246, 242, 0.84)",
    textFaint: useDark
      ? "rgba(17, 17, 17, 0.56)"
      : "rgba(247, 246, 242, 0.62)",
  };
}

export function darkenHex(hex: string, factor = 0.78): string {
  const [r, g, b] = hexToRgb(hex);
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n * factor)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1 && ctx.measureText(clipped + "…").width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return clipped + "…";
}

function getReleaseTextureKey(release: Release): string {
  return `${config.activePlaylist}_${release.code}_${release.id}`;
}

/**
 * Generates or updates in-place the vertical spine canvas texture for a record box.
 */
export function getSpineTexture(release: Release): THREE.CanvasTexture {
  void ensureCanvasFontsReady();
  const cacheKey = getReleaseTextureKey(release);
  const colorSignature = `${config.activePlaylist}_${release.code}_${release.spineColor}_${release.title}_${release.embeddable}_${fontEpoch}`;
  let tex = spineTextureCache.get(cacheKey);

  if (tex && (tex as any).__sig === colorSignature) {
    return tex;
  }

  const w = 160;
  const h = 640;
  const canvas = tex
    ? (tex.image as HTMLCanvasElement)
    : document.createElement("canvas");
  if (!tex) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d")!;
  const s = w / 256;

  ctx.save();
  ctx.scale(s, s);

  const vw = 256;
  const vh = 1024;

  // 1. Base spine color
  ctx.fillStyle = release.spineColor || "#2B7A78";
  ctx.fillRect(0, 0, vw, vh);

  const { useDark: isLight, textPrimary, textSecondary, textFaint } =
    getWcagTextPalette(release.spineColor || "#2B7A78");

  // 2. Subtle vertical edge bevel highlights
  const edgeGrad = ctx.createLinearGradient(0, 0, vw, 0);
  edgeGrad.addColorStop(0, "rgba(255, 255, 255, 0.28)");
  edgeGrad.addColorStop(0.06, "rgba(255, 255, 255, 0.06)");
  edgeGrad.addColorStop(0.92, "rgba(0, 0, 0, 0.04)");
  edgeGrad.addColorStop(1, "rgba(0, 0, 0, 0.24)");
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, vw, vh);

  // Top edge highlight
  const topGrad = ctx.createLinearGradient(0, 0, 0, 32);
  topGrad.addColorStop(0, "rgba(255, 255, 255, 0.22)");
  topGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, vw, 32);

  // 3. Faint code number at the top (+ small ↗ icon if unavailable per Section B)
  const numericCode = release.code.split("-")[1] || release.code;
  ctx.fillStyle = textFaint;
  ctx.font = `500 22px ${CANVAS_FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(
    release.embeddable === false ? `${numericCode} ↗` : numericCode,
    vw / 2,
    34
  );

  ctx.fillStyle = isLight ? "rgba(17,17,17,0.12)" : "rgba(255,255,255,0.14)";
  ctx.fillRect(48, 72, vw - 96, 2);

  // 4. Rotated 90° vertical Title (Geist 700, filling ~70% of spine height with auto-fit)
  // and Artist (Geist 500 at ~55% of title size)
  ctx.save();
  ctx.translate(vw / 2, 108);
  ctx.rotate(Math.PI / 2);

  const maxTextSpan = vh * 0.7;
  let titleSize = 46;
  ctx.font = `700 ${titleSize}px ${CANVAS_FONT_STACK}`;
  while (titleSize > 28 && ctx.measureText(release.title).width > maxTextSpan) {
    titleSize -= 2;
    ctx.font = `700 ${titleSize}px ${CANVAS_FONT_STACK}`;
  }

  ctx.fillStyle = textPrimary;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(truncateText(ctx, release.title, maxTextSpan), 0, -4);

  const artistSize = Math.max(18, Math.round(titleSize * 0.55));
  ctx.font = `500 ${artistSize}px ${CANVAS_FONT_STACK}`;
  ctx.fillStyle = textSecondary;
  ctx.textBaseline = "top";
  ctx.fillText(truncateText(ctx, release.artist, maxTextSpan), 0, 6);

  ctx.restore();

  // 5. Contrast circle mark near the bottom of each spine
  const markY = vh - 82;
  const markX = vw / 2;
  ctx.beginPath();
  ctx.arc(markX, markY, 18, 0, Math.PI * 2);
  ctx.strokeStyle = isLight ? "#111111" : "#F5F4F0";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(markX, markY, 7, 0, Math.PI * 2);
  ctx.fillStyle = isLight ? "#F5F4F0" : "#111111";
  ctx.fill();

  // 6. Soft ambient-occlusion gradient at the bottom where it meets the rail
  const aoGrad = ctx.createLinearGradient(0, vh - 140, 0, vh);
  aoGrad.addColorStop(0, "rgba(0, 0, 0, 0)");
  aoGrad.addColorStop(0.65, "rgba(0, 0, 0, 0.14)");
  aoGrad.addColorStop(1, "rgba(0, 0, 0, 0.42)");
  ctx.fillStyle = aoGrad;
  ctx.fillRect(0, vh - 140, vw, 140);

  ctx.restore();

  if (!tex) {
    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    spineTextureCache.set(cacheKey, tex);
  }
  (tex as any).__release = release;
  (tex as any).__sig = colorSignature;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates or updates in-place the back cover texture (tracklist, barcode, brand mark).
 */
export function getBackCoverTexture(release: Release): THREE.CanvasTexture {
  void ensureCanvasFontsReady();
  const cacheKey = getReleaseTextureKey(release);
  const sig = `${config.activePlaylist}_${release.code}_${release.spineColor}_${fontEpoch}`;
  let tex = backTextureCache.get(cacheKey);
  if (tex && (tex as any).__sig === sig) {
    return tex;
  }

  const res = 512;
  const canvas = tex
    ? (tex.image as HTMLCanvasElement)
    : document.createElement("canvas");
  if (!tex) {
    canvas.width = res;
    canvas.height = res;
  }
  const ctx = canvas.getContext("2d")!;
  const s = res / 1024;

  ctx.save();
  ctx.scale(s, s);

  const size = 1024;
  ctx.fillStyle = "#F4F3EE";
  ctx.fillRect(0, 0, size, size);

  const [r, g, b] = hexToRgb(release.spineColor);
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.05)`;
  ctx.fillRect(0, 0, size, size);

  // Subtle paper top highlight (no colored/purple stripe)
  ctx.fillStyle = "rgba(255, 255, 255, 0.6)";
  ctx.fillRect(0, 0, size, 3);

  const pad = 64;
  const colW = size - pad * 2;
  ctx.fillStyle = "#444440";
  ctx.font = `500 24px ${CANVAS_FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const tracklistLabel =
    config.timeline === "rank" ? "NEXT IN THE RANKING" : "ALSO ON THE SHELF";
  ctx.fillText(`${release.code} · TRACKLIST / ${tracklistLabel}`, pad, pad);

  ctx.fillStyle = "rgba(17, 17, 17, 0.16)";
  ctx.fillRect(pad, pad + 42, colW, 2);

  const tracks =
    release.tracks && release.tracks.length > 0
      ? release.tracks
      : [{ n: 1, title: release.title, durationSec: release.durationSec }];

  tracks.forEach((tr, i) => {
    const rowY = pad + 68 + i * 68;
    ctx.fillStyle = "#444440";
    ctx.font = `500 24px ${CANVAS_FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.fillText(String(tr.n).padStart(2, "0"), pad, rowY);

    ctx.fillStyle = "#111111";
    ctx.font = `${i === 0 ? 600 : 500} 26px ${CANVAS_FONT_STACK}`;
    ctx.fillText(truncateText(ctx, tr.title, colW - 150), pad + 56, rowY - 1);

    ctx.fillStyle = "#444440";
    ctx.font = `500 24px ${CANVAS_FONT_STACK}`;
    ctx.textAlign = "right";
    ctx.fillText(formatDuration(tr.durationSec), pad + colW, rowY);

    ctx.fillStyle = "rgba(17, 17, 17, 0.1)";
    ctx.fillRect(pad, rowY + 44, colW, 1.5);
  });

  ctx.textAlign = "left";
  ctx.fillStyle = "#444440";
  ctx.font = `400 24px ${CANVAS_FONT_STACK}`;
  ctx.fillText(truncateText(ctx, release.blurb, colW), pad, pad + 435);

  ctx.fillStyle = "#555550";
  ctx.font = `500 21px ${CANVAS_FONT_STACK}`;
  const metaFooter =
    config.timeline === "rank"
      ? `RANK #${release.rank || 1} OF ${release.total || 1} · ${getRankTier(release.rank || 1).label} · ${release.artist.toUpperCase()}`
      : `ADDED ${release.addedLabel} 2026 · ${release.artist.toUpperCase()}`;
  ctx.fillText(truncateText(ctx, metaFooter, colW), pad, pad + 482);

  const bottomY = size - 88;
  ctx.beginPath();
  ctx.arc(pad + 18, bottomY, 18, 0, Math.PI * 2);
  ctx.fillStyle = "#111111";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(pad + 18, bottomY, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#E5484D";
  ctx.fill();

  ctx.fillStyle = "#111111";
  ctx.font = `600 24px ${CANVAS_FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(config.brand, pad + 48, bottomY - 2);

  ctx.fillStyle = "#8A8A86";
  ctx.font = `500 17px ${CANVAS_FONT_STACK}`;
  ctx.fillText(config.tagline, pad + 48, bottomY + 24);

  const bcW = 220;
  const bcH = 82;
  const bcX = size - pad - bcW;
  const bcY = size - pad - bcH - 18;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(bcX - 12, bcY - 10, bcW + 24, bcH + 40);
  ctx.strokeStyle = "rgba(17, 17, 17, 0.12)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bcX - 12, bcY - 10, bcW + 24, bcH + 40);

  ctx.fillStyle = "#111111";
  let cursorX = bcX;
  const seedStr = release.id + release.code;
  for (let i = 0; i < 42 && cursorX < bcX + bcW - 4; i++) {
    const charCode = seedStr.charCodeAt(i % seedStr.length);
    const barW = (charCode % 3) + 2;
    const gapW = ((charCode >> 2) % 3) + 2;
    ctx.fillRect(cursorX, bcY, barW, bcH);
    cursorX += barW + gapW;
  }

  ctx.font = `500 16px ${CANVAS_FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${release.code} · 2026`, bcX + bcW / 2, bcY + bcH + 6);

  const aoGrad = ctx.createLinearGradient(0, size - 110, 0, size);
  aoGrad.addColorStop(0, "rgba(0,0,0,0)");
  aoGrad.addColorStop(1, "rgba(0,0,0,0.22)");
  ctx.fillStyle = aoGrad;
  ctx.fillRect(0, size - 110, size, 110);

  ctx.restore();

  if (!tex) {
    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    backTextureCache.set(cacheKey, tex);
  }
  (tex as any).__release = release;
  (tex as any).__sig = sig;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates or updates in-place the 1:1 front cover texture with typography overlays.
 */
export function getFrontCoverTexture(
  release: Release,
  imageSourceUrl?: string,
  lowRes = false
): THREE.CanvasTexture {
  void ensureCanvasFontsReady();
  const resolution = lowRes ? 128 : 512;
  const cacheKey = `${getReleaseTextureKey(release)}_${resolution}`;

  const drawCoverLayout = (
    canvas: HTMLCanvasElement,
    tex: THREE.CanvasTexture,
    img?: HTMLImageElement
  ) => {
    const ctx = canvas.getContext("2d")!;
    const s = resolution / 1024;
    ctx.fillStyle = release.spineColor || "#2B7A78";
    ctx.fillRect(0, 0, resolution, resolution);

    const activeImg = img || ((tex as any).__img as HTMLImageElement | undefined);
    if (img) {
      (tex as any).__img = img;
    }

    if (activeImg) {
      const iw = activeImg.naturalWidth || activeImg.width;
      const ih = activeImg.naturalHeight || activeImg.height;

      let sx = (iw - Math.min(iw, ih)) / 2;
      let sy = (ih - Math.min(iw, ih)) / 2;
      let sq = Math.min(iw, ih);

      if (Math.abs(iw - ih) > 4) {
        const probe = document.createElement("canvas");
        probe.width = iw;
        probe.height = ih;
        const pCtx = probe.getContext("2d");
        if (pCtx) {
          pCtx.drawImage(activeImg, 0, 0);
          const data = pCtx.getImageData(0, 0, iw, ih).data;
          const isRowDark = (y: number) => {
            let sum = 0;
            let count = 0;
            const step = Math.max(4, Math.floor(iw / 32));
            for (let x = Math.floor(iw * 0.15); x < Math.floor(iw * 0.85); x += step) {
              const idx = (y * iw + x) * 4;
              sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
              count++;
            }
            return count > 0 && sum / count < 22;
          };
          let top = 0;
          while (top < ih * 0.3 && isRowDark(top)) top++;
          let bot = ih - 1;
          while (bot > ih * 0.7 && isRowDark(bot)) bot--;
          const activeH = Math.max(32, bot - top + 1);
          sq = Math.min(iw, activeH);
          sx = Math.floor((iw - sq) / 2);
          sy = Math.floor(top + (activeH - sq) / 2);
        }
      }

      ctx.drawImage(activeImg, sx, sy, sq, sq, 0, 0, resolution, resolution);
    }

    ctx.save();
    ctx.scale(s, s);
    const vSize = 1024;

    if (config.coverOverlayText) {
      const topGrad = ctx.createLinearGradient(0, 0, 0, 320);
      topGrad.addColorStop(0, "rgba(10, 10, 10, 0.76)");
      topGrad.addColorStop(0.58, "rgba(10, 10, 10, 0.34)");
      topGrad.addColorStop(1, "rgba(10, 10, 10, 0)");
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, vSize, 320);
    } else {
      const topGrad = ctx.createLinearGradient(0, 0, 0, 140);
      topGrad.addColorStop(0, "rgba(10, 10, 10, 0.38)");
      topGrad.addColorStop(1, "rgba(10, 10, 10, 0)");
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, vSize, 140);
    }

    const botGrad = ctx.createLinearGradient(0, vSize - 160, 0, vSize);
    botGrad.addColorStop(0, "rgba(10, 10, 10, 0)");
    botGrad.addColorStop(1, "rgba(10, 10, 10, 0.54)");
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, vSize - 160, vSize, 160);

    if (!lowRes) {
      const pad = 48;

      if (config.coverOverlayText) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
        ctx.font = `500 27px ${CANVAS_FONT_STACK}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(truncateText(ctx, release.artist, 680), pad, pad);

        ctx.fillStyle = "#FFFFFF";
        ctx.font = `600 48px ${CANVAS_FONT_STACK}`;
        ctx.fillText(truncateText(ctx, release.title, 760), pad, pad + 38);
      }

      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.font = `500 22px ${CANVAS_FONT_STACK}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText(release.code, vSize - pad, pad - 6);

      const botY = vSize - pad - 6;
      ctx.beginPath();
      ctx.arc(pad + 13, botY, 13, 0, Math.PI * 2);
      ctx.fillStyle = "#111111";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(pad + 13, botY, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = "#E5484D";
      ctx.fill();

      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.font = `500 20px ${CANVAS_FONT_STACK}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(config.brand, pad + 34, botY);

      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.font = `500 22px ${CANVAS_FONT_STACK}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText("2026", vSize - pad, botY);
    }

    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, vSize - 2, vSize - 2);
    ctx.restore();

    tex.needsUpdate = true;
  };

  if (frontTextureCache.has(cacheKey)) {
    const existing = frontTextureCache.get(cacheKey)!;
    (existing as any).__redraw = () =>
      drawCoverLayout(existing.image as HTMLCanvasElement, existing);
    if (imageSourceUrl && !(existing as any).__hasCroppedSource) {
      (existing as any).__hasCroppedSource = true;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () =>
        drawCoverLayout(existing.image as HTMLCanvasElement, existing, img);
      img.src = imageSourceUrl;
    }
    return existing;
  }

  const canvas = document.createElement("canvas");
  canvas.width = resolution;
  canvas.height = resolution;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = lowRes ? 2 : 4;
  (tex as any).__redraw = () => drawCoverLayout(canvas, tex);

  drawCoverLayout(canvas, tex);

  const img = new Image();
  img.crossOrigin = "anonymous";
  if (imageSourceUrl) {
    (tex as any).__hasCroppedSource = true;
  }
  img.onload = () => drawCoverLayout(canvas, tex, img);
  img.src =
    imageSourceUrl || `/api/cover?url=${encodeURIComponent(release.coverUrl)}`;

  frontTextureCache.set(cacheKey, tex);
  return tex;
}

/**
 * Generates or updates in-place the grooved black vinyl disc texture with colored center label,
 * pink-white specular sheen, outer "TITLE · ARTIST · 2026" arc text, and bold title arc.
 */
export function getVinylTexture(release: Release): THREE.CanvasTexture {
  void ensureCanvasFontsReady();
  const cacheKey = getReleaseTextureKey(release);
  const sig = `${config.activePlaylist}_${release.code}_${release.labelColor}_${release.title}_${fontEpoch}`;
  let tex = vinylTextureCache.get(cacheKey);
  if (tex && (tex as any).__sig === sig) {
    return tex;
  }

  const res = 1024;
  const canvas = tex
    ? (tex.image as HTMLCanvasElement)
    : document.createElement("canvas");
  if (!tex) {
    canvas.width = res;
    canvas.height = res;
  }
  const ctx = canvas.getContext("2d")!;

  const size = 1024;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.485;
  const labelR = outerR * 0.245;
  const holeR = labelR * 0.295;

  ctx.clearRect(0, 0, res, res);
  ctx.save();

  // Base deep plum-black (#1A0E14) vinyl disc
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = "#1A0E14";
  ctx.fill();

  // Soft pink-white anisotropic specular sheen across the vinyl
  const sheenGrad = ctx.createLinearGradient(0, 0, size, size);
  sheenGrad.addColorStop(0, "rgba(255, 235, 245, 0)");
  sheenGrad.addColorStop(0.38, "rgba(255, 228, 240, 0.03)");
  sheenGrad.addColorStop(0.47, "rgba(255, 232, 244, 0.22)");
  sheenGrad.addColorStop(0.5, "rgba(255, 248, 252, 0.32)");
  sheenGrad.addColorStop(0.53, "rgba(255, 228, 242, 0.22)");
  sheenGrad.addColorStop(0.62, "rgba(255, 228, 240, 0.03)");
  sheenGrad.addColorStop(1, "rgba(255, 235, 245, 0)");
  ctx.fillStyle = sheenGrad;
  ctx.fill();

  // Secondary cross-axis subtle sheen lobe
  const sheenGrad2 = ctx.createLinearGradient(size, 0, 0, size);
  sheenGrad2.addColorStop(0, "rgba(255, 255, 255, 0)");
  sheenGrad2.addColorStop(0.46, "rgba(255, 230, 240, 0.01)");
  sheenGrad2.addColorStop(0.5, "rgba(255, 236, 246, 0.09)");
  sheenGrad2.addColorStop(0.54, "rgba(255, 230, 240, 0.01)");
  sheenGrad2.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheenGrad2;
  ctx.fill();

  // 8 distinct concentric groove bands + fine micro-grooves
  const grooveSpan = outerR - labelR - 24;
  const bandStep = grooveSpan / 8;
  for (let i = 1; i <= 8; i++) {
    const rBand = labelR + 12 + i * bandStep;
    ctx.beginPath();
    ctx.arc(cx, cy, rBand, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 245, 250, 0.16)";
    ctx.lineWidth = 2.4;
    ctx.stroke();
  }

  for (let r = labelR + 14; r < outerR - 8; r += 4) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle =
      r % 8 === 0
        ? "rgba(255, 255, 255, 0.055)"
        : "rgba(0, 0, 0, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Outer rim highlight
  ctx.beginPath();
  ctx.arc(cx, cy, outerR - 1.5, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Colored Center Label
  ctx.beginPath();
  ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
  ctx.fillStyle = release.labelColor || "#A3D9C9";
  ctx.fill();

  const labelLum = getRelativeLuminance(release.labelColor || "#A3D9C9");
  const labelInk = labelLum > 0.4 ? "#111111" : "#F5F4F0";
  const labelMuted =
    labelLum > 0.4 ? "rgba(17, 17, 17, 0.68)" : "rgba(245, 244, 240, 0.72)";

  // Decorative concentric rings on the center label
  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.91, 0, Math.PI * 2);
  ctx.strokeStyle =
    labelLum > 0.4 ? "rgba(17,17,17,0.22)" : "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.52, 0, Math.PI * 2);
  ctx.strokeStyle =
    labelLum > 0.4 ? "rgba(17,17,17,0.14)" : "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // 1. Outer edge curved text: "TITLE · ARTIST · 2026"
  const edgeString = `${release.title.toUpperCase()} · ${release.artist.toUpperCase()} · 2026 · ${release.code} · `;
  const edgeRadius = labelR * 0.78;
  ctx.fillStyle = labelMuted;
  ctx.font = `500 13px ${CANVAS_FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const maxEdgeChars = Math.min(edgeString.length, 54);
  const edgeAngleStep = (Math.PI * 1.84) / maxEdgeChars;
  const edgeStartAngle = -Math.PI * 0.92;

  for (let i = 0; i < maxEdgeChars; i++) {
    const ch = edgeString[i];
    const theta = edgeStartAngle + i * edgeAngleStep;
    ctx.save();
    ctx.translate(
      cx + Math.cos(theta) * edgeRadius,
      cy + Math.sin(theta) * edgeRadius
    );
    ctx.rotate(theta + Math.PI / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  }

  // 2. Inner bold title written along an upper arc
  const shortTitle = release.title.toUpperCase().slice(0, 24);
  const titleRadius = labelR * 0.62;
  ctx.fillStyle = labelInk;
  ctx.font = `700 18px ${CANVAS_FONT_STACK}`;
  const titleArcSpan = Math.min(Math.PI * 1.15, shortTitle.length * 0.095);
  const titleStart = -Math.PI / 2 - titleArcSpan / 2;
  const titleStep =
    shortTitle.length > 1 ? titleArcSpan / (shortTitle.length - 1) : 0;

  for (let i = 0; i < shortTitle.length; i++) {
    const theta = titleStart + i * titleStep;
    ctx.save();
    ctx.translate(
      cx + Math.cos(theta) * titleRadius,
      cy + Math.sin(theta) * titleRadius
    );
    ctx.rotate(theta + Math.PI / 2);
    ctx.fillText(shortTitle[i], 0, 0);
    ctx.restore();
  }

  // Catalog code & 33 1/3 RPM at bottom of label
  ctx.fillStyle = labelInk;
  ctx.font = `500 13px ${CANVAS_FONT_STACK}`;
  ctx.fillText(`${release.code} · 33⅓ RPM`, cx, cy + labelR * 0.34);

  // Punch out center hole
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(cx, cy, holeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (!tex) {
    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    vinylTextureCache.set(cacheKey, tex);
  }
  (tex as any).__release = release;
  (tex as any).__sig = sig;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Part 2c: Dedicated 2048×2048 high-resolution center label texture with mipmaps & anisotropy 16
 * so the label text remains razor-sharp when zoomed to S = 24..70 (filling the 1440×900 viewport).
 * Prints (Geist 600/500, uppercase, tracking 0.14em, dark ink):
 * - Song title on an arc along the label's outer ring;
 * - "ARTIST · 2026" on an arc on the opposite side;
 * - Code (e.g. R26-021) and "SIDE A" as small straight or arc text;
 * - Two concentric hairline circles at 40% and 65% of the label radius;
 * - Centre hole about 30% of the label radius.
 */
export function getLabelTexture(release: Release): THREE.CanvasTexture {
  void ensureCanvasFontsReady();
  const cacheKey = getReleaseTextureKey(release);
  const sig = `lbl2048_${config.activePlaylist}_${release.labelColor}_${release.title}_${release.artist}_${release.code}_${fontEpoch}`;
  let tex = labelTextureCache.get(cacheKey);
  if (tex && (tex as any).__sig === sig) {
    return tex;
  }

  const size = 2048;
  const canvas = tex
    ? (tex.image as HTMLCanvasElement)
    : document.createElement("canvas");
  if (!tex) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext("2d")!;

  const cx = size / 2;
  const cy = size / 2;
  const labelR = size * 0.49; // 1003.5 px
  const holeR = labelR * 0.295; // 30% of label radius

  ctx.clearRect(0, 0, size, size);
  ctx.save();

  // Keep the label's colour; if very dark, lift slightly so dark ink (#111111) has strong contrast
  const rawHex = release.labelColor || "#D66853";
  const [r0, g0, b0] = hexToRgb(rawHex);
  const lum = getRelativeLuminance(rawHex);
  const lift = lum < 0.2 ? 0.36 : lum < 0.3 ? 0.18 : 0;
  const rFill = Math.round(r0 + (245 - r0) * lift);
  const gFill = Math.round(g0 + (242 - g0) * lift);
  const bFill = Math.round(b0 + (236 - b0) * lift);

  // Outer label disc
  ctx.beginPath();
  ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
  ctx.fillStyle = `rgb(${rFill}, ${gFill}, ${bFill})`;
  ctx.fill();

  // Subtle paper-grain radial shading on the label
  const radGrad = ctx.createRadialGradient(cx, cy, holeR, cx, cy, labelR);
  radGrad.addColorStop(0, "rgba(255, 255, 255, 0.08)");
  radGrad.addColorStop(0.65, "rgba(255, 255, 255, 0)");
  radGrad.addColorStop(1, "rgba(17, 17, 17, 0.08)");
  ctx.fillStyle = radGrad;
  ctx.fill();

  const darkInk = "#111111";
  const darkInkSoft = "rgba(17, 17, 17, 0.78)";
  const hairlineInk = "rgba(17, 17, 17, 0.28)";

  // Outer border hairline at 94% of labelR
  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.94, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(17, 17, 17, 0.18)";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Two concentric hairline circles at 65% and 40% of the label radius
  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.65, 0, Math.PI * 2);
  ctx.strokeStyle = hairlineInk;
  ctx.lineWidth = 3.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.4, 0, Math.PI * 2);
  ctx.strokeStyle = hairlineInk;
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // Helper to draw tracked arc text around (cx, cy)
  const drawArcText = (
    text: string,
    radius: number,
    centerAngle: number,
    font: string,
    color: string,
    trackingEm: number,
    bottomOutward = false
  ) => {
    const clean = text.toUpperCase().trim();
    if (!clean) return;
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const fontSizeMatch = font.match(/(\d+)px/);
    const fontSizePx = fontSizeMatch ? parseFloat(fontSizeMatch[1]) : 48;
    const trackingPx = fontSizePx * trackingEm;

    const charWidths = Array.from(clean).map((ch) => ctx.measureText(ch).width);
    const totalArcLen =
      charWidths.reduce((a, b) => a + b, 0) +
      Math.max(0, clean.length - 1) * trackingPx;
    const maxSpan = Math.PI * 1.38;
    const totalAngle = Math.min(maxSpan, totalArcLen / radius);
    const scaleStep =
      totalArcLen / radius > maxSpan
        ? maxSpan / (totalArcLen / radius)
        : 1;

    if (!bottomOutward) {
      // Upper arc (clockwise)
      let curAngle = centerAngle - totalAngle / 2;
      for (let i = 0; i < clean.length; i++) {
        const w = charWidths[i] * scaleStep;
        const halfCharAngle = w / 2 / radius;
        curAngle += halfCharAngle;
        ctx.save();
        ctx.translate(
          cx + Math.cos(curAngle) * radius,
          cy + Math.sin(curAngle) * radius
        );
        ctx.rotate(curAngle + Math.PI / 2);
        ctx.fillText(clean[i], 0, 0);
        ctx.restore();
        curAngle += halfCharAngle + (trackingPx * scaleStep) / radius;
      }
    } else {
      // Opposite side arc (counter-clockwise so letters read upright along bottom)
      let curAngle = centerAngle + totalAngle / 2;
      for (let i = 0; i < clean.length; i++) {
        const w = charWidths[i] * scaleStep;
        const halfCharAngle = w / 2 / radius;
        curAngle -= halfCharAngle;
        ctx.save();
        ctx.translate(
          cx + Math.cos(curAngle) * radius,
          cy + Math.sin(curAngle) * radius
        );
        ctx.rotate(curAngle - Math.PI / 2);
        ctx.fillText(clean[i], 0, 0);
        ctx.restore();
        curAngle -= halfCharAngle + (trackingPx * scaleStep) / radius;
      }
    }
    ctx.restore();
  };

  // 1. Song title on an arc along the label's outer ring (between 65% and 94% -> 79.5% R)
  const shortTitle =
    release.title.length > 34
      ? `${release.title.slice(0, 32).trim()}…`
      : release.title;
  drawArcText(
    shortTitle,
    labelR * 0.79,
    -Math.PI / 2,
    `600 54px ${CANVAS_FONT_STACK}`,
    darkInk,
    0.14,
    false
  );

  // 2. "ARTIST · 2026" on an arc on the opposite side
  const shortArtist =
    release.artist.length > 26
      ? `${release.artist.slice(0, 24).trim()}…`
      : release.artist;
  drawArcText(
    `${shortArtist} · 2026`,
    labelR * 0.79,
    Math.PI / 2,
    `500 46px ${CANVAS_FONT_STACK}`,
    darkInkSoft,
    0.14,
    true
  );

  // 3. Code (e.g. S26-021) and "SIDE A" as small straight/arc text in the 40%–65% band
  const drawTrackedStraight = (
    str: string,
    xCenter: number,
    yCenter: number,
    font: string,
    color: string,
    trackingEm: number
  ) => {
    const up = str.toUpperCase();
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const fontSizeMatch = font.match(/(\d+)px/);
    const fontSizePx = fontSizeMatch ? parseFloat(fontSizeMatch[1]) : 36;
    const trackPx = fontSizePx * trackingEm;
    const widths = Array.from(up).map((c) => ctx.measureText(c).width);
    const totalW =
      widths.reduce((a, b) => a + b, 0) + Math.max(0, up.length - 1) * trackPx;
    let curX = xCenter - totalW / 2;
    for (let i = 0; i < up.length; i++) {
      ctx.fillText(up[i], curX, yCenter);
      curX += widths[i] + trackPx;
    }
    ctx.restore();
  };

  drawTrackedStraight(
    release.code,
    cx - labelR * 0.525,
    cy,
    `500 34px ${CANVAS_FONT_STACK}`,
    darkInk,
    0.14
  );
  drawTrackedStraight(
    "SIDE A",
    cx + labelR * 0.525,
    cy,
    `500 34px ${CANVAS_FONT_STACK}`,
    darkInk,
    0.14
  );
  drawArcText(
    "33⅓ RPM · STEREO",
    labelR * 0.525,
    -Math.PI / 2,
    `500 30px ${CANVAS_FONT_STACK}`,
    darkInkSoft,
    0.14,
    false
  );

  // 4. Centre hole (~29.5% of label radius) with thin dark rim that sits seamlessly inside the DOM wipe ring
  ctx.beginPath();
  ctx.arc(cx, cy, holeR, 0, Math.PI * 2);
  ctx.strokeStyle = "#111111";
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(cx, cy, holeR - 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (!tex) {
    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 16;
    labelTextureCache.set(cacheKey, tex);
  }
  (tex as any).__release = release;
  (tex as any).__sig = sig;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Part 2b: Concentric groove bump/roughness height map so the vinyl clearcoat material
 * shows crisp dark groove rings with lighter bevels under the pink-lavender reflection.
 */
export function getVinylBumpTexture(): THREE.CanvasTexture {
  if (vinylBumpTextureSingleton) return vinylBumpTextureSingleton;
  const size = 1024;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.485;
  const labelR = outerR * 0.26;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, size, size);

  for (let r = labelR + 6; r < outerR - 4; r += 2.5) {
    const isBandEdge = Math.floor(r) % 34 === 0;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = isBandEdge
      ? "#F0F0F0"
      : Math.floor(r) % 5 === 0
      ? "#D4D4D4"
      : "#2B2B2B";
    ctx.lineWidth = isBandEdge ? 2.2 : 1.1;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  vinylBumpTextureSingleton = tex;
  return tex;
}

/**
 * Generates the brushed-aluminium turntable platter texture:
 * fine radial/conic metallic grain, bright specular streak, machined strobe rim.
 */
export function getPlatterTexture(): THREE.CanvasTexture {
  if (platterTextureSingleton) return platterTextureSingleton;

  const size = 1024;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.49;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, size, size);
  ctx.save();

  // Base machined aluminium disc (#D8D8D4)
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = "#D8D8D4";
  ctx.fill();
  ctx.clip();

  // Conic / radial anisotropic metallic specular wedges
  const wedges = 240;
  for (let i = 0; i < wedges; i++) {
    const a0 = (i / wedges) * Math.PI * 2;
    const a1 = ((i + 1.2) / wedges) * Math.PI * 2;
    const spec1 = Math.pow(Math.max(0, Math.cos(a0 + 0.65)), 6);
    const spec2 = Math.pow(Math.max(0, Math.cos(a0 - 2.49)), 6);
    const shade = Math.pow(Math.max(0, Math.sin(a0 * 2)), 2);
    const lum = Math.min(252, Math.round(196 + spec1 * 64 + spec2 * 58 - shade * 28));
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, a0, a1);
    ctx.closePath();
    ctx.fillStyle = `rgb(${lum}, ${lum}, ${Math.max(0, lum - 2)})`;
    ctx.fill();
  }

  // Fine concentric brushed lathe grain rings
  for (let r = 16; r < outerR; r += 3) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle =
      r % 6 === 0
        ? "rgba(255, 255, 255, 0.24)"
        : "rgba(30, 30, 28, 0.09)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Inner machined chamfer ring
  ctx.beginPath();
  ctx.arc(cx, cy, outerR * 0.36, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.38)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Outer machined bevel rim + strobe dots
  ctx.beginPath();
  ctx.arc(cx, cy, outerR - 6, 0, Math.PI * 2);
  ctx.strokeStyle = "#8C8C86";
  ctx.lineWidth = 8;
  ctx.stroke();

  const strobeCount = 120;
  for (let i = 0; i < strobeCount; i++) {
    const theta = (i / strobeCount) * Math.PI * 2;
    const sx = cx + Math.cos(theta) * (outerR - 6);
    const sy = cy + Math.sin(theta) * (outerR - 6);
    ctx.beginPath();
    ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = "#1E1E1C";
    ctx.fill();
  }

  // Bright diagonal specular streak across platter
  const streak = ctx.createLinearGradient(0, size * 0.15, size, size * 0.85);
  streak.addColorStop(0, "rgba(255, 255, 255, 0)");
  streak.addColorStop(0.45, "rgba(255, 255, 255, 0.04)");
  streak.addColorStop(0.5, "rgba(255, 255, 255, 0.42)");
  streak.addColorStop(0.55, "rgba(255, 255, 255, 0.04)");
  streak.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = streak;
  ctx.fillRect(0, 0, size, size);

  // Center spindle collar
  ctx.beginPath();
  ctx.arc(cx, cy, 24, 0, Math.PI * 2);
  ctx.fillStyle = "#E8E8E4";
  ctx.fill();
  ctx.strokeStyle = "#5A5A56";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 9, 0, Math.PI * 2);
  ctx.fillStyle = "#2C2C2A";
  ctx.fill();

  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  platterTextureSingleton = tex;
  return tex;
}

/**
 * Generates the brushed gray metal rail texture with the dashed black line pattern along its front face.
 */
export function getRailTexture(): THREE.CanvasTexture {
  if (railTextureSingleton) return railTextureSingleton;

  const w = 1024;
  const h = 128;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const metalGrad = ctx.createLinearGradient(0, 0, 0, h);
  metalGrad.addColorStop(0, "#D5D5D0");
  metalGrad.addColorStop(0.18, "#C2C2BC");
  metalGrad.addColorStop(0.55, "#B0B0AA");
  metalGrad.addColorStop(0.85, "#9C9C96");
  metalGrad.addColorStop(1, "#82827C");
  ctx.fillStyle = metalGrad;
  ctx.fillRect(0, 0, w, h);

  for (let y = 0; y < h; y += 2) {
    ctx.fillStyle =
      y % 4 === 0 ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)";
    ctx.fillRect(0, y, w, 1);
  }

  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.fillRect(0, 0, w, 4);

  const dashY = Math.floor(h * 0.48);
  ctx.fillStyle = "#181818";
  for (let x = 0; x < w; x += 24) {
    ctx.fillRect(x + 4, dashY, 12, 4);
  }

  ctx.fillStyle = "rgba(17, 17, 17, 0.22)";
  ctx.fillRect(0, dashY + 14, w, 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(8, 1);
  tex.needsUpdate = true;

  railTextureSingleton = tex;
  return tex;
}
