import React, { useCallback, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { config, getRankTier } from "./config";
import type { Release } from "./types/release";
import {
  analyzeAndCropCover,
  computeDetailTokensFromHex,
} from "./utils/coverAnalysis";
import ShelfScene, {
  type CarouselController,
  type HoveredSpineInfo,
  type PickAnimState,
} from "./components/shelf3d/ShelfScene";
import OverlappingText from "./components/ui/OverlappingText";
import Timeline2026 from "./components/shelf/Timeline2026";
import CustomCursor from "./components/ui/CustomCursor";
import DetailPage, { type DetailDomRefs } from "./components/detail/DetailPage";
import DockedMiniPlayer from "./components/player/DockedMiniPlayer";
import Shelf2DFallback from "./components/shelf/Shelf2DFallback";

function checkWebGLSupport(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext("webgl2") ||
          canvas.getContext("webgl") ||
          canvas.getContext("experimental-webgl"))
    );
  } catch {
    return false;
  }
}

const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTHS_TITLE = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const MOOD_DOT_PALETTE = [
  "#E5484D", // Red (default)
  "#D48C24", // Warm Amber
  "#2B7A78", // Deep Teal
  "#3B82A6", // Ambient Cerulean
  "#8E44AD", // Plum
  "#2E8B57", // Emerald
  "#E06D3B", // Burnt Coral
];

function getEyebrowDotColor(release: Release, index: number): string {
  if (index === 0) return "#E5484D"; // Default red on record #1
  const g = (release.genre || "").toUpperCase();
  if (g.includes("AMBIENT") || g.includes("OST")) return "#2B7A78";
  if (g.includes("DISCO") || g.includes("FUNK") || g.includes("SOUL")) return "#D48C24";
  if (g.includes("RAP") || g.includes("HIP")) return "#3B6FD4";
  if (g.includes("LIVE")) return "#E06D3B";
  if (g.includes("ROCK") || g.includes("POP")) return "#E5484D";

  // When no genre is set, use a stable hue per month or mood index
  let hash = release.month * 7 + index;
  for (let i = 0; i < release.id.length; i++) {
    hash += release.id.charCodeAt(i);
  }
  return MOOD_DOT_PALETTE[hash % MOOD_DOT_PALETTE.length];
}

function formatAddedNice(iso: string, fallback: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return `${d.getUTCDate()} ${MONTHS_TITLE[d.getUTCMonth()]}`;
}

export default function App() {
  const [releases, setReleases] = useState<Release[]>([]);
  const [croppedCovers, setCroppedCovers] = useState<Record<string, string>>({});
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredSpine, setHoveredSpine] = useState<HoveredSpineInfo | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const [isDetailOpen, setIsDetailOpen] = useState<boolean>(false);
  const [isDetailRevealing, setIsDetailRevealing] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [isCanvasFrozen, setIsCanvasFrozen] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playProgress, setPlayProgress] = useState<number>(0);
  const [radioMode, setRadioMode] = useState<boolean>(false);
  const [webglSupported] = useState<boolean>(() => checkWebGLSupport());

  const seekToRef = useRef<((ratio: number) => void) | null>(null);
  const carouselRef = useRef<CarouselController | null>(null);
  const releasesLenRef = useRef<number>(0);
  releasesLenRef.current = releases.length;

  // Shared mutable state read by R3F useFrame and DOM sync at 60fps during the pick transition (0.00 -> 3.90s)
  const pickAnimRef = useRef<PickAnimState>({
    tlTime: 0,
    dimOthers: 0,
    shelfVinylShrink: 0,
    stageMorph: 0,
    platterAlpha: 0,
    vinylDrop: 0,
    vinylHoldGrow: 0,
    logS: 0,
    vinylCenterDrift: 0,
    sheenWash: 0,
    canvasPaused: false,
    cameraPush: 0,
    circleWipe: 0,
    sharedFlight: 0,
    vinylScreenPct: { x: 62, y: 45 },
    vinylScreenPx: { x: 892.8, y: 405, vw: 1440, vh: 900 },
    coverProj: { cx: 660, cy: 400, size: 360 },
    vinylProj: { cx: 840, cy: 400, size: 345 },
  });

  // Imperative proxy values for Part 1 (chrome 40ms stagger) & Part 3 (detail page 1.90 -> 3.90s entrances)
  const domAnimRef = useRef({
    chromeHeader: 0,
    chromeInfo: 0,
    chromeArrows: 0,
    chromeTimeline: 0,
    chromeFooter: 0,
    reducedFade: 0,
    coverOpacity: 0,
    coverRotY: -80,
    coverRotX: 3,
    coverTxVw: 4.0,
    coverTyVh: 35.0,
    coverScale: 0.85,
    shadowAlpha: 0,
    backAlpha: 0,
    backY: 6,
    eyebrowAlpha: 0,
    eyebrowY: 6,
    artistY: 108,
    title1Y: 100,
    title2Y: 100,
    trackHairlineAlpha: 0,
    track0Alpha: 0,
    track0Y: 12,
    track1Alpha: 0,
    track1Y: 12,
    track2Alpha: 0,
    track2Y: 12,
    track3Alpha: 0,
    track3Y: 12,
    track4Alpha: 0,
    track4Y: 12,
    playAlpha: 0,
    playY: 12,
    vinylOpacity: 0,
    vinylLeftPct: 2.0,
    vinylSpinDeg: 0,
  });

  const detailDomRefs = useRef<DetailDomRefs>({
    backBtn: null,
    topRight: null,
    eyebrow: null,
    artistInner: null,
    titleLine1Inner: null,
    titleLine2Inner: null,
    trackHairline: null,
    trackRows: [],
    playPill: null,
    footnote: null,
    coverRig: null,
    coverBox: null,
    coverShadow: null,
    vinylOffset: null,
    vinylDisc: null,
    playerSlot: null,
  });

  const headerRef = useRef<HTMLElement>(null);
  const headerPlatterTextRef = useRef<HTMLDivElement>(null);
  const centerInfoBlurRef = useRef<HTMLDivElement>(null);
  const leftArrowRef = useRef<HTMLButtonElement>(null);
  const rightArrowRef = useRef<HTMLButtonElement>(null);
  const timelineWrapRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const canvasMainRef = useRef<HTMLElement>(null);
  const ringOverlayRef = useRef<HTMLDivElement>(null);
  const detailRevealingRef = useRef<boolean>(false);
  const detailArrivedAtRef = useRef<number>(0);
  const lastLiveIndexRef = useRef<number>(0);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hoveredKeyRef = useRef<string | null>(null);
  const isTransitioningRef = useRef<boolean>(false);
  const isDetailOpenRef = useRef<boolean>(false);

  const onCarouselFrame = useCallback(
    (activeRealIndex: number, frac: number) => {
      if (
        pickAnimRef.current.tlTime > 0.001 ||
        isTransitioningRef.current ||
        isDetailOpenRef.current
      ) {
        return;
      }
      if (activeRealIndex !== lastLiveIndexRef.current) {
        lastLiveIndexRef.current = activeRealIndex;
        setSelectedIndex(activeRealIndex);
      }
      // Section E: Continuous info & header text blur (0 -> 6px) and vertical shift (0 -> 8px)
      const t = Math.min(1, frac * 2); // 0 at center, 1 at 0.5
      const blurPx = (t * 6).toFixed(2);
      const shiftY = (t * 8).toFixed(2);
      const op = (1 - t * 0.65).toFixed(3);
      if (centerInfoBlurRef.current) {
        centerInfoBlurRef.current.style.filter = t > 0.02 ? `blur(${blurPx}px)` : "none";
        centerInfoBlurRef.current.style.transform = `translate3d(0, ${shiftY}px, 0)`;
        centerInfoBlurRef.current.style.opacity = op;
      }
      if (headerPlatterTextRef.current) {
        headerPlatterTextRef.current.style.filter = t > 0.02 ? `blur(${(t * 4.5).toFixed(2)}px)` : "none";
        headerPlatterTextRef.current.style.transform = `translate3d(0, ${(t * 5).toFixed(2)}px, 0)`;
        headerPlatterTextRef.current.style.opacity = op;
      }
    },
    []
  );

  // Section C: no React re-render per mouse move — only when the hovered spine changes.
  // Position updates are written straight to the tooltip element's transform.
  const handleHoverSpine = useCallback((info: HoveredSpineInfo | null) => {
    if (!info) {
      if (hoveredKeyRef.current !== null) {
        hoveredKeyRef.current = null;
        hoveredKeyRef.current = null;
    setHoveredSpine(null);
      }
      return;
    }
    const key = `${info.codeNumber}|${info.title}`;
    if (key !== hoveredKeyRef.current) {
      hoveredKeyRef.current = key;
      setHoveredSpine(info);
      return;
    }
    if (tooltipRef.current) {
      tooltipRef.current.style.transform = `translate3d(${info.x + 14}px, ${info.y}px, 0) translateY(-50%)`;
    }
  }, []);
  const bottomClusterRef = useRef<HTMLDivElement>(null);
  const wipeOverlayRef = useRef<HTMLDivElement>(null);
  const pickTimelineRef = useRef<gsap.core.Timeline | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const isRecap = config.timeline === "rank";
    const title = isRecap
      ? `${config.brand} — ${config.playlistName}`
      : `${config.playlistName} — ${config.brand}`;
    const description = isRecap
      ? `My ${config.playlistName} as a 3D record shelf. Every song from my most-played list, ranked, playable on the platter.`
      : `An interactive 3D vinyl record shelf and player archiving the ${config.playlistName}.`;

    document.title = title;
    const setMeta = (selector: string, content: string) => {
      const el = document.querySelector<HTMLMetaElement>(selector);
      if (el) el.setAttribute("content", content);
    };
    setMeta('meta[name="description"]', description);
    setMeta('meta[property="og:title"]', title);
    setMeta('meta[property="og:description"]', description);
    setMeta('meta[name="twitter:title"]', title);
    setMeta('meta[name="twitter:description"]', description);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const apiUrl = `/api/playlist?playlist=${encodeURIComponent(config.playlistId)}&mode=${encodeURIComponent(config.activePlaylist)}`;
        const res = await fetch(apiUrl);
        const headerPlaylistId = res.headers.get("X-Playlist-Id");
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          const serverPlaylistId = headerPlaylistId || errData.playlistId || config.playlistId;
          console.error("[IwasHere] /api/playlist error", {
            status: res.status,
            playlistId: serverPlaylistId,
            message: errData.message,
          });
          throw new Error(
            errData.message ||
              `API returned HTTP ${res.status} (playlistId: ${serverPlaylistId})`
          );
        }
        const data: Release[] = await res.json();
        const serverPlaylistId = headerPlaylistId || config.playlistId;
        if (!Array.isArray(data) || data.length === 0) {
          console.error("[IwasHere] /api/playlist returned empty list", {
            status: res.status,
            playlistId: serverPlaylistId,
          });
          throw new Error(
            `Playlist returned 0 playable items (HTTP ${res.status}, playlistId: ${serverPlaylistId}).`
          );
        }
        if (cancelled) return;
        setReleases(data);
        setLoading(false);

        const BATCH_SIZE = 8;
        for (let i = 0; i < data.length; i += BATCH_SIZE) {
          if (cancelled) break;
          const slice = data.slice(i, i + BATCH_SIZE);
          const results = await Promise.all(
            slice.map(async (item) => ({
              id: item.id,
              analysis: await analyzeAndCropCover(item.id, item.coverUrl),
            }))
          );
          if (cancelled) break;
          const newCrops: Record<string, string> = {};
          const colorMap = new Map<string, { spineColor: string; labelColor: string }>();
          for (const { id, analysis } of results) {
            if (analysis.croppedSquareUrl) {
              newCrops[id] = analysis.croppedSquareUrl;
            }
            colorMap.set(id, {
              spineColor: analysis.spineColor,
              labelColor: analysis.labelColor,
            });
          }
          setCroppedCovers((prev) => ({ ...prev, ...newCrops }));
          setReleases((prev) =>
            prev.map((r) => {
              const c = colorMap.get(r.id);
              return c ? { ...r, spineColor: c.spineColor, labelColor: c.labelColor } : r;
            })
          );
        }
      } catch (err: any) {
        console.error("[IwasHere] Failed to load /api/playlist:", err);
        if (!cancelled) {
          setError(err?.message || "Failed to load playlist from /api/playlist");
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Synchronizes all DOM elements (chrome stagger, hole clip-path + #111 ring, and DetailPage Part 3 entrances)
   * imperatively from `pickAnimRef.current` & `domAnimRef.current` with ZERO React state updates per frame.
   */
  const syncPickDomState = useCallback(() => {
    const state = pickAnimRef.current;
    const dom = domAnimRef.current;
    const dRefs = detailDomRefs.current;
    const tlTime = state.tlTime;

    // 1. Part 1 (0.00–0.35s): Chrome 40ms stagger fade to 0
    if (headerRef.current) {
      const op = Math.max(0, 1 - dom.chromeHeader);
      headerRef.current.style.opacity = `${op.toFixed(3)}`;
      headerRef.current.style.transform = `translate3d(0, ${(dom.chromeHeader * -6).toFixed(2)}px, 0)`;
      headerRef.current.style.pointerEvents = dom.chromeHeader > 0.05 ? "none" : "auto";
    }
    if (centerInfoBlurRef.current && tlTime > 0.0001) {
      const op = Math.max(0, 1 - dom.chromeInfo);
      centerInfoBlurRef.current.style.opacity = `${op.toFixed(3)}`;
      centerInfoBlurRef.current.style.transform = `translate3d(0, ${(dom.chromeInfo * 6).toFixed(2)}px, 0)`;
      centerInfoBlurRef.current.style.pointerEvents = dom.chromeInfo > 0.05 ? "none" : "auto";
    } else if (centerInfoBlurRef.current && tlTime <= 0.0001) {
      centerInfoBlurRef.current.style.opacity = "1";
      centerInfoBlurRef.current.style.transform = "translate3d(0, 0, 0)";
      centerInfoBlurRef.current.style.pointerEvents = "auto";
    }
    const arrowOp = `${Math.max(0, 1 - dom.chromeArrows).toFixed(3)}`;
    const arrowTrans = `translate3d(0, ${(dom.chromeArrows * 6).toFixed(2)}px, 0)`;
    const arrowPe = dom.chromeArrows > 0.05 ? "none" : "auto";
    if (leftArrowRef.current) {
      leftArrowRef.current.style.opacity = arrowOp;
      leftArrowRef.current.style.transform = arrowTrans;
      leftArrowRef.current.style.pointerEvents = arrowPe;
    }
    if (rightArrowRef.current) {
      rightArrowRef.current.style.opacity = arrowOp;
      rightArrowRef.current.style.transform = arrowTrans;
      rightArrowRef.current.style.pointerEvents = arrowPe;
    }
    if (timelineWrapRef.current) {
      const op = Math.max(0, 1 - dom.chromeTimeline);
      timelineWrapRef.current.style.opacity = `${op.toFixed(3)}`;
      timelineWrapRef.current.style.transform = `translate3d(0, ${(dom.chromeTimeline * 6).toFixed(2)}px, 0)`;
      timelineWrapRef.current.style.pointerEvents = dom.chromeTimeline > 0.05 ? "none" : "auto";
    }
    if (footerRef.current) {
      const op = Math.max(0, 1 - dom.chromeFooter);
      footerRef.current.style.opacity = `${op.toFixed(3)}`;
      footerRef.current.style.transform = `translate3d(0, ${(dom.chromeFooter * 6).toFixed(2)}px, 0)`;
      footerRef.current.style.pointerEvents = dom.chromeFooter > 0.05 ? "none" : "auto";
    }
    if (tooltipRef.current && tlTime > 0.001) {
      tooltipRef.current.style.opacity = "0";
    }

    // 2. Part 2d (1.30–2.05s): The centre hole of the label is the circle through which the detail page appears
    const vw = state.vinylScreenPx.vw || (typeof window !== "undefined" ? window.innerWidth : 1440);
    const vh = state.vinylScreenPx.vh || (typeof window !== "undefined" ? window.innerHeight : 900);

    // Compute exact screen-space center (--cx, --cy): locked to 3D projected vinyl centre
    const driftPctX = 62.0 + (50.0 - 62.0) * state.vinylCenterDrift;
    const driftPctY = 45.0 + (47.0 - 45.0) * state.vinylCenterDrift;
    const cx =
      tlTime >= 0.55 && state.vinylScreenPx.x > 0
        ? state.vinylScreenPx.x
        : (driftPctX / 100) * vw;
    const cy =
      tlTime >= 0.55 && state.vinylScreenPx.y > 0
        ? state.vinylScreenPx.y
        : (driftPctY / 100) * vh;

    const S = Math.exp(state.logS);
    const r = S * 13 * (vw / 1440);
    const maxCornerDist = Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy));
    const holeCoversViewport = tlTime >= 1.98 || r - Math.max(3, 0.04 * r) >= maxCornerDist;

    if (reducedMotion) {
      if (wipeOverlayRef.current) {
        if (dom.reducedFade <= 0.001) {
          wipeOverlayRef.current.style.visibility = "hidden";
          wipeOverlayRef.current.style.pointerEvents = "none";
          wipeOverlayRef.current.style.opacity = "0";
          wipeOverlayRef.current.style.clipPath = "none";
        } else {
          wipeOverlayRef.current.style.visibility = "visible";
          wipeOverlayRef.current.style.pointerEvents = dom.reducedFade >= 0.98 ? "auto" : "none";
          wipeOverlayRef.current.style.opacity = `${dom.reducedFade.toFixed(3)}`;
          wipeOverlayRef.current.style.clipPath = "none";
        }
      }
      if (ringOverlayRef.current) {
        ringOverlayRef.current.style.visibility = "hidden";
      }
    } else {
      if (wipeOverlayRef.current) {
        wipeOverlayRef.current.style.opacity = "1";
        if (tlTime < 1.295) {
          wipeOverlayRef.current.style.visibility = "hidden";
          wipeOverlayRef.current.style.pointerEvents = "none";
          wipeOverlayRef.current.style.setProperty("--cx", `${cx.toFixed(1)}px`);
          wipeOverlayRef.current.style.setProperty("--cy", `${cy.toFixed(1)}px`);
          wipeOverlayRef.current.style.setProperty("--r", `0px`);
          wipeOverlayRef.current.style.clipPath = `circle(var(--r) at var(--cx) var(--cy))`;
        } else if (!holeCoversViewport) {
          wipeOverlayRef.current.style.visibility = "visible";
          wipeOverlayRef.current.style.pointerEvents = "none";
          wipeOverlayRef.current.style.setProperty("--cx", `${cx.toFixed(1)}px`);
          wipeOverlayRef.current.style.setProperty("--cy", `${cy.toFixed(1)}px`);
          wipeOverlayRef.current.style.setProperty("--r", `${r.toFixed(2)}px`);
          wipeOverlayRef.current.style.clipPath = `circle(var(--r) at var(--cx) var(--cy))`;
        } else {
          // Hole is larger than viewport diagonal: drop clip-path, detail page is live
          wipeOverlayRef.current.style.visibility = "visible";
          wipeOverlayRef.current.style.pointerEvents = tlTime >= 3.85 ? "auto" : "none";
          wipeOverlayRef.current.style.clipPath = "none";
        }
      }

      if (ringOverlayRef.current) {
        if (tlTime < 1.295 || holeCoversViewport) {
          ringOverlayRef.current.style.visibility = "hidden";
        } else {
          const diam = r * 2;
          const borderW = Math.max(3, 0.04 * r);
          ringOverlayRef.current.style.visibility = "visible";
          ringOverlayRef.current.style.width = `${diam.toFixed(2)}px`;
          ringOverlayRef.current.style.height = `${diam.toFixed(2)}px`;
          ringOverlayRef.current.style.borderWidth = `${borderW.toFixed(2)}px`;
          ringOverlayRef.current.style.transform = `translate3d(${(cx - r).toFixed(
            2
          )}px, ${(cy - r).toFixed(2)}px, 0)`;
        }
      }

      // Hide canvas and pause shelf scene once the hole covers the viewport (~2.00s)
      const pauseShelf = tlTime >= 2.02;
      state.canvasPaused = pauseShelf;
      if (canvasMainRef.current) {
        canvasMainRef.current.style.visibility = pauseShelf ? "hidden" : "visible";
      }
    }

    // 3. Part 3 (1.90–3.90s): Detail page element entrances
    if (dRefs.coverRig) {
      dRefs.coverRig.style.opacity = `${dom.coverOpacity.toFixed(3)}`;
    }
    if (dRefs.coverBox) {
      dRefs.coverBox.style.transform = `translate3d(${dom.coverTxVw.toFixed(
        3
      )}vw, ${dom.coverTyVh.toFixed(3)}vh, 0) scale(${dom.coverScale.toFixed(
        4
      )}) rotateY(${dom.coverRotY.toFixed(2)}deg) rotateX(${dom.coverRotX.toFixed(2)}deg)`;
    }
    if (dRefs.coverShadow) {
      dRefs.coverShadow.style.opacity = `${dom.shadowAlpha.toFixed(3)}`;
    }
    if (dRefs.backBtn) {
      dRefs.backBtn.style.opacity = `${dom.backAlpha.toFixed(3)}`;
      dRefs.backBtn.style.transform = `translate3d(0, ${dom.backY.toFixed(2)}px, 0)`;
    }
    if (dRefs.topRight) {
      dRefs.topRight.style.opacity = `${dom.eyebrowAlpha.toFixed(3)}`;
      dRefs.topRight.style.transform = `translate3d(0, ${dom.eyebrowY.toFixed(2)}px, 0)`;
    }
    if (dRefs.eyebrow) {
      dRefs.eyebrow.style.opacity = `${dom.eyebrowAlpha.toFixed(3)}`;
      dRefs.eyebrow.style.transform = `translate3d(0, ${dom.eyebrowY.toFixed(2)}px, 0)`;
    }
    if (dRefs.artistInner) {
      dRefs.artistInner.style.transform = `translate3d(0, ${dom.artistY.toFixed(2)}%, 0)`;
    }
    if (dRefs.titleLine1Inner) {
      dRefs.titleLine1Inner.style.transform = `translate3d(0, ${dom.title1Y.toFixed(2)}%, 0)`;
    }
    if (dRefs.titleLine2Inner) {
      dRefs.titleLine2Inner.style.transform = `translate3d(0, ${dom.title2Y.toFixed(2)}%, 0)`;
    }
    if (dRefs.trackHairline) {
      dRefs.trackHairline.style.opacity = `${dom.trackHairlineAlpha.toFixed(3)}`;
    }
    const rowAlphas = [
      dom.track0Alpha,
      dom.track1Alpha,
      dom.track2Alpha,
      dom.track3Alpha,
      dom.track4Alpha,
    ];
    const rowYs = [dom.track0Y, dom.track1Y, dom.track2Y, dom.track3Y, dom.track4Y];
    for (let i = 0; i < 5; i++) {
      const rEl = dRefs.trackRows[i];
      if (rEl) {
        rEl.style.opacity = `${rowAlphas[i].toFixed(3)}`;
        rEl.style.transform = `translate3d(0, ${rowYs[i].toFixed(2)}px, 0)`;
      }
    }
    if (dRefs.playPill) {
      dRefs.playPill.style.opacity = `${dom.playAlpha.toFixed(3)}`;
      dRefs.playPill.style.transform = `translate3d(0, ${dom.playY.toFixed(2)}px, 0)`;
    }
    if (dRefs.footnote) {
      dRefs.footnote.style.opacity = `${dom.playAlpha.toFixed(3)}`;
      dRefs.footnote.style.transform = `translate3d(0, ${dom.playY.toFixed(2)}px, 0)`;
    }
    if (dRefs.vinylOffset) {
      dRefs.vinylOffset.style.opacity = `${dom.vinylOpacity.toFixed(3)}`;
      dRefs.vinylOffset.style.left = `${dom.vinylLeftPct.toFixed(2)}%`;
    }
    if (dRefs.vinylDisc) {
      dRefs.vinylDisc.style.transform = `rotate(${dom.vinylSpinDeg.toFixed(2)}deg)`;
    }
  }, [reducedMotion]);

  /**
   * Single GSAP master timeline (0.00 -> 3.90 s).
   * Mutates refs imperatively with zero React state per frame.
   */
  const ensurePickTimeline = useCallback(() => {
    if (pickTimelineRef.current) {
      pickTimelineRef.current.kill();
    }

    const state = pickAnimRef.current;
    const dom = domAnimRef.current;

    // Reset initial states
    state.tlTime = 0;
    state.dimOthers = 0;
    state.shelfVinylShrink = 0;
    state.stageMorph = 0;
    state.platterAlpha = 0;
    state.vinylDrop = 0;
    state.vinylHoldGrow = 0;
    state.logS = 0;
    state.vinylCenterDrift = 0;
    state.sheenWash = 0;
    state.canvasPaused = false;

    dom.chromeHeader = 0;
    dom.chromeInfo = 0;
    dom.chromeArrows = 0;
    dom.chromeTimeline = 0;
    dom.chromeFooter = 0;
    dom.reducedFade = 0;
    dom.coverOpacity = 0;
    dom.coverRotY = -80;
    dom.coverRotX = 3;
    dom.coverTxVw = 4.0;
    dom.coverTyVh = 35.0;
    dom.coverScale = 0.85;
    dom.shadowAlpha = 0;
    dom.backAlpha = 0;
    dom.backY = 6;
    dom.eyebrowAlpha = 0;
    dom.eyebrowY = 6;
    dom.artistY = 108;
    dom.title1Y = 100;
    dom.title2Y = 100;
    dom.trackHairlineAlpha = 0;
    dom.track0Alpha = 0;
    dom.track0Y = 12;
    dom.track1Alpha = 0;
    dom.track1Y = 12;
    dom.track2Alpha = 0;
    dom.track2Y = 12;
    dom.track3Alpha = 0;
    dom.track3Y = 12;
    dom.track4Alpha = 0;
    dom.track4Y = 12;
    dom.playAlpha = 0;
    dom.playY = 12;
    dom.vinylOpacity = 0;
    dom.vinylLeftPct = 2.0;
    dom.vinylSpinDeg = 0;

    if (reducedMotion) {
      // prefers-reduced-motion: keep the 0.35s cross-fade (the only place a cross-fade is allowed)
      dom.coverOpacity = 1;
      dom.coverRotY = -8;
      dom.coverRotX = 3;
      dom.coverTxVw = 0;
      dom.coverTyVh = 0;
      dom.coverScale = 1;
      dom.shadowAlpha = 1;
      dom.backAlpha = 1;
      dom.backY = 0;
      dom.eyebrowAlpha = 1;
      dom.eyebrowY = 0;
      dom.artistY = 0;
      dom.title1Y = 0;
      dom.title2Y = 0;
      dom.trackHairlineAlpha = 1;
      dom.track0Alpha = 1;
      dom.track0Y = 0;
      dom.track1Alpha = 0.72;
      dom.track1Y = 0;
      dom.track2Alpha = 0.72;
      dom.track2Y = 0;
      dom.track3Alpha = 0.72;
      dom.track3Y = 0;
      dom.track4Alpha = 0.72;
      dom.track4Y = 0;
      dom.playAlpha = 1;
      dom.playY = 0;
      dom.vinylOpacity = 1;
      dom.vinylLeftPct = 52;

      const tl = gsap.timeline({
        paused: true,
        onUpdate: () => {
          state.tlTime = tl.time();
          syncPickDomState();
        },
        onComplete: () => {
          detailArrivedAtRef.current = performance.now();
          isDetailOpenRef.current = true;
          isTransitioningRef.current = false;
          setIsDetailOpen(true);
          setIsCanvasFrozen(true);
          setIsTransitioning(false);
        },
        onReverseComplete: () => {
          detailRevealingRef.current = false;
          isDetailOpenRef.current = false;
          isTransitioningRef.current = false;
          setIsDetailRevealing(false);
          setIsDetailOpen(false);
          setIsTransitioning(false);
        },
      });
      tl.to(
        dom,
        {
          chromeHeader: 1,
          chromeInfo: 1,
          chromeArrows: 1,
          chromeTimeline: 1,
          chromeFooter: 1,
          reducedFade: 1,
          duration: 0.35,
          ease: "power2.inOut",
        },
        0
      );
      pickTimelineRef.current = tl;
      return tl;
    }

    const tl = gsap.timeline({
      paused: true,
      onUpdate: () => {
        state.tlTime = tl.time();
        syncPickDomState();
      },
      onComplete: () => {
        detailArrivedAtRef.current = performance.now();
        isDetailOpenRef.current = true;
        isTransitioningRef.current = false;
        setIsDetailOpen(true);
        setIsCanvasFrozen(true);
        setIsTransitioning(false);
      },
      onReverseComplete: () => {
        detailRevealingRef.current = false;
        isDetailOpenRef.current = false;
        isTransitioningRef.current = false;
        state.canvasPaused = false;
        if (canvasMainRef.current) {
          canvasMainRef.current.style.visibility = "visible";
        }
        setIsDetailRevealing(false);
        setIsDetailOpen(false);
        setIsTransitioning(false);
      },
    });

    // =========================================================================
    // PART 1 — Keep what exists, but retime (0.00 -> 1.30 s)
    // =========================================================================
    // 0.00–0.35s: Header, info block, arrows, timeline and footer fade to 0 (40ms stagger), power2.out
    // At t = 0.25 chrome is ~70% faded; by t = 0.37 (< 0.40) all chrome is gone (opacity = 0)
    tl.fromTo(
      dom,
      { chromeHeader: 0 },
      { chromeHeader: 1, duration: 0.28, ease: "power1.out", immediateRender: false },
      0.0
    );
    tl.fromTo(
      dom,
      { chromeInfo: 0 },
      { chromeInfo: 1, duration: 0.26, ease: "power1.out", immediateRender: false },
      0.04
    );
    tl.fromTo(
      dom,
      { chromeArrows: 0 },
      { chromeArrows: 1, duration: 0.24, ease: "power1.out", immediateRender: false },
      0.08
    );
    tl.fromTo(
      dom,
      { chromeTimeline: 0 },
      { chromeTimeline: 1, duration: 0.22, ease: "power1.out", immediateRender: false },
      0.12
    );
    tl.fromTo(
      dom,
      { chromeFooter: 0 },
      { chromeFooter: 1, duration: 0.20, ease: "power1.out", immediateRender: false },
      0.16
    );
    tl.fromTo(
      state,
      { dimOthers: 0 },
      { dimOthers: 1, duration: 0.35, ease: "power2.out", immediateRender: false },
      0.0
    );

    // 0.00–0.25s: Small vinyl peeking in front of the selected cover shrinks to a point and disappears by 0.25
    tl.fromTo(
      state,
      { shelfVinylShrink: 0 },
      { shelfVinylShrink: 1, duration: 0.25, ease: "power2.out", immediateRender: false },
      0.0
    );

    // 0.25–0.65s: The shelf opens (selected -11% W, right +16% W, far-left -4% W)
    // At t = 0.40 the gap is visibly widening (~36% open) so the platter sheen is clearly visible
    tl.fromTo(
      state,
      { stageMorph: 0 },
      { stageMorph: 0.36, duration: 0.15, ease: "power2.inOut", immediateRender: false },
      0.25
    );
    tl.to(
      state,
      { stageMorph: 1, duration: 0.25, ease: "expo.out" },
      0.4
    );

    // Brushed-metal platter fades in over 0.2s in the gap (0.25 -> 0.45s) so sheen is visible at t = 0.40
    tl.fromTo(
      state,
      { platterAlpha: 0 },
      { platterAlpha: 1, duration: 0.2, ease: "power2.out", immediateRender: false },
      0.25
    );

    // 0.55–0.95s: Vinyl slides out of sleeve's right edge, along the platter, to centre of gap (just emerging at 0.65)
    tl.fromTo(
      state,
      { vinylDrop: 0 },
      { vinylDrop: 0.28, duration: 0.1, ease: "power1.in", immediateRender: false },
      0.55
    );
    tl.to(
      state,
      { vinylDrop: 1, duration: 0.3, ease: "expo.out" },
      0.65
    );

    // 0.95–1.30s: Hold. Vinyl rests at centre of gap, spins at 33 1/3 rpm, and grows slightly (~3%), none
    tl.fromTo(
      state,
      { vinylHoldGrow: 0 },
      { vinylHoldGrow: 1, duration: 0.35, ease: "none", immediateRender: false },
      0.95
    );

    // =========================================================================
    // PART 2 — The zoom into the record (1.30 -> 2.10 s)
    // =========================================================================
    // 2a. Exponential zoom factor S = exp(logS) interpolated in log space
    tl.fromTo(
      state,
      { logS: 0 },
      { logS: Math.log(1.25), duration: 0.2, ease: "none", immediateRender: false },
      1.3
    );
    tl.to(state, { logS: Math.log(3.0), duration: 0.15, ease: "none" }, 1.5);
    tl.to(state, { logS: Math.log(24.0), duration: 0.15, ease: "none" }, 1.65);
    tl.to(state, { logS: Math.log(40.5), duration: 0.1, ease: "none" }, 1.8);
    tl.to(state, { logS: Math.log(70.0), duration: 0.1, ease: "none" }, 1.9);
    tl.to(state, { logS: Math.log(140.0), duration: 0.1, ease: "none" }, 2.0);

    // Vinyl centre drifts from rest (62% W, 45% H) to screen centre (50% W, 47% H) between 1.30 and 1.80, power2.inOut
    tl.fromTo(
      state,
      { vinylCenterDrift: 0 },
      { vinylCenterDrift: 1, duration: 0.5, ease: "power2.inOut", immediateRender: false },
      1.3
    );

    // 2b. Soft pink-lavender reflection washes over upper 60% of disc between 1.50 and 1.80
    tl.fromTo(
      state,
      { sheenWash: 0 },
      { sheenWash: 1, duration: 0.3, ease: "sine.inOut", immediateRender: false },
      1.5
    );

    // =========================================================================
    // PART 3 — The detail page arrives (1.90 -> 3.90 s)
    // =========================================================================
    // 1.95–2.55s: Detail cover swings up from edge-on (-80deg, +35vh, +4vw, scale 0.85)
    // Checkpoints: 2.00 edge-on lower right (-78deg, 32vh, 3.8vw, scale 0.86); 2.10 ~-55deg & 14vh low; 2.20 almost face-on & 8vh low; 2.50 at rest (-8deg)
    tl.fromTo(
      dom,
      { coverOpacity: 0 },
      { coverOpacity: 1, duration: 0.01, ease: "none", immediateRender: false },
      1.95
    );
    tl.fromTo(
      dom,
      { coverRotY: -80, coverTxVw: 4.0, coverTyVh: 35.0, coverScale: 0.85 },
      {
        coverRotY: -78,
        coverTxVw: 3.8,
        coverTyVh: 32.0,
        coverScale: 0.86,
        duration: 0.05,
        ease: "power1.in",
        immediateRender: false,
      },
      1.95
    );
    tl.to(
      dom,
      {
        coverRotY: -55,
        coverTxVw: 2.2,
        coverTyVh: 14.0,
        coverScale: 0.92,
        duration: 0.1,
        ease: "power2.out",
      },
      2.0
    );
    tl.to(
      dom,
      {
        coverRotY: -16,
        coverTxVw: 0.8,
        coverTyVh: 8.0,
        coverScale: 0.97,
        duration: 0.1,
        ease: "power2.out",
      },
      2.1
    );
    tl.to(
      dom,
      {
        coverRotY: -8,
        coverTxVw: 0,
        coverTyVh: 0,
        coverScale: 1.0,
        duration: 0.35,
        ease: "expo.out",
      },
      2.2
    );

    // 2.20–2.60s: Soft contact shadow under the cover fades in
    tl.fromTo(
      dom,
      { shadowAlpha: 0 },
      { shadowAlpha: 1, duration: 0.4, ease: "power2.out", immediateRender: false },
      2.2
    );

    // 2.25–2.50s (starting slightly at 2.15 so it is visibly appearing at 2.20): "Back to the shelf" button
    tl.fromTo(
      dom,
      { backAlpha: 0, backY: 6 },
      { backAlpha: 1, backY: 0, duration: 0.34, ease: "power2.out", immediateRender: false },
      2.16
    );

    // 2.45–2.80s: Top-right label and eyebrow line (genre/month)
    tl.fromTo(
      dom,
      { eyebrowAlpha: 0, eyebrowY: 6 },
      {
        eyebrowAlpha: 1,
        eyebrowY: 0,
        duration: 0.35,
        ease: "power2.out",
        immediateRender: false,
      },
      2.45
    );

    // 2.45–2.85s: Artist line and title lines masked reveal (translateY(100%) -> 0, expo.out, 60ms stagger)
    // At t = 2.50 the title is about 35% revealed (title1Y = 65%)
    tl.fromTo(
      dom,
      { artistY: 108 },
      { artistY: 0, duration: 0.34, ease: "expo.out", immediateRender: false },
      2.4
    );
    tl.fromTo(
      dom,
      { title1Y: 100 },
      { title1Y: 65, duration: 0.05, ease: "power1.out", immediateRender: false },
      2.45
    );
    tl.to(
      dom,
      { title1Y: 0, duration: 0.29, ease: "expo.out" },
      2.5
    );
    tl.fromTo(
      dom,
      { title2Y: 100 },
      { title2Y: 0, duration: 0.34, ease: "expo.out", immediateRender: false },
      2.51
    );

    // 2.65–3.15s: Tracklist rows (opacity 0 -> 1, y 12px -> 0, 50ms stagger, power3.out)
    tl.fromTo(
      dom,
      { trackHairlineAlpha: 0 },
      { trackHairlineAlpha: 1, duration: 0.25, ease: "power3.out", immediateRender: false },
      2.65
    );
    const rowTargets = [1, 0.72, 0.72, 0.72, 0.72];
    for (let i = 0; i < 5; i++) {
      const aKey = `track${i}Alpha` as keyof typeof dom;
      const yKey = `track${i}Y` as keyof typeof dom;
      tl.fromTo(
        dom,
        { [aKey]: 0, [yKey]: 12 },
        {
          [aKey]: rowTargets[i],
          [yKey]: 0,
          duration: 0.3,
          ease: "power3.out",
          immediateRender: false,
        },
        2.65 + i * 0.05
      );
    }

    // 2.80–3.20s: Play pill and its footnote
    tl.fromTo(
      dom,
      { playAlpha: 0, playY: 12 },
      { playAlpha: 1, playY: 0, duration: 0.4, ease: "power3.out", immediateRender: false },
      2.8
    );

    // 2.85–3.90s (starting from hidden at 2.75 so it starts peeking at 2.80): Vinyl slides out of cover and spins, expo.out
    tl.fromTo(
      dom,
      { vinylOpacity: 0 },
      { vinylOpacity: 1, duration: 0.01, ease: "none", immediateRender: false },
      2.75
    );
    tl.fromTo(
      dom,
      { vinylLeftPct: 2.0 },
      { vinylLeftPct: 10.5, duration: 0.05, ease: "power1.in", immediateRender: false },
      2.75
    );
    tl.to(
      dom,
      { vinylLeftPct: 52.0, duration: 1.1, ease: "expo.out" },
      2.8
    );
    tl.fromTo(
      dom,
      { vinylSpinDeg: 0 },
      { vinylSpinDeg: 228, duration: 1.15, ease: "none", immediateRender: false },
      2.75
    );

    pickTimelineRef.current = tl;
    return tl;
  }, [reducedMotion, syncPickDomState]);

  const triggerPickTransition = useCallback(() => {
    if (isDetailOpenRef.current || isTransitioningRef.current) return;
    isTransitioningRef.current = true;
    hoveredKeyRef.current = null;
    if (tooltipRef.current) {
      tooltipRef.current.style.opacity = "0";
    }
    const tl = ensurePickTimeline();
    tl.timeScale(1);
    tl.play(0);
  }, [ensurePickTimeline]);

  const reversePickTransition = useCallback(() => {
    const tl = pickTimelineRef.current;
    if (!tl) return;
    isDetailOpenRef.current = false;
    isTransitioningRef.current = true;
    pickAnimRef.current.canvasPaused = false;
    if (canvasMainRef.current) {
      canvasMainRef.current.style.visibility = "visible";
    }
    setIsDetailOpen(false);
    // Resume canvas 1 frame before the ring closes
    setIsCanvasFrozen(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        tl.timeScale(1.8);
        tl.reverse();
      });
    });
  }, []);

  const handleNextOnShelfFromDetail = useCallback(
    (nextIdx: number) => {
      const tl = pickTimelineRef.current;
      isDetailOpenRef.current = false;
      isTransitioningRef.current = false;
      pickAnimRef.current.canvasPaused = false;
      if (canvasMainRef.current) {
        canvasMainRef.current.style.visibility = "visible";
      }
      setIsCanvasFrozen(false);
      setIsDetailOpen(false);
      setIsDetailRevealing(false);
      detailRevealingRef.current = false;
      setIsTransitioning(false);
      if (tl) {
        tl.pause(0);
      }
      pickAnimRef.current.tlTime = 0;
      syncPickDomState();
      setSelectedIndex(nextIdx);
      carouselRef.current?.jumpToIndex(nextIdx);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          triggerPickTransition();
        });
      });
    },
    [syncPickDomState, triggerPickTransition]
  );

  // Expose deterministic seek hook for automated visual verification (0.00 -> 3.90s)
  useEffect(() => {
    (window as any).__IWASHERE_SEEK_PICK__ = (timeSec: number | null) => {
      if (timeSec === null) {
        if (pickTimelineRef.current) {
          pickTimelineRef.current.pause(0);
        }
        pickAnimRef.current.tlTime = 0;
        pickAnimRef.current.canvasPaused = false;
        isDetailOpenRef.current = false;
        isTransitioningRef.current = false;
        if (canvasMainRef.current) {
          canvasMainRef.current.style.visibility = "visible";
        }
        syncPickDomState();
        setIsDetailOpen(false);
        setIsTransitioning(false);
        setIsCanvasFrozen(false);
        return;
      }
      hoveredKeyRef.current = null;
      if (tooltipRef.current) {
        tooltipRef.current.style.opacity = "0";
      }
      const clampedT = Math.max(0, Math.min(3.9, timeSec));
      const isComplete = clampedT >= 3.89;
      isDetailOpenRef.current = isComplete;
      setIsDetailOpen(isComplete);
      isTransitioningRef.current = !isComplete;
      setIsTransitioning(!isComplete);
      // Keep R3F canvas active when seeking to any t < 2.05 so useFrame updates 3D transforms & projections
      pickAnimRef.current.canvasPaused = false;
      setIsCanvasFrozen(false);
      const tl = ensurePickTimeline();
      tl.pause(clampedT);
      pickAnimRef.current.tlTime = clampedT;
      syncPickDomState();
    };
    (window as any).__IWASHERE_SELECT_INDEX__ = (idx: number) => {
      carouselRef.current?.jumpToIndex(idx);
      setSelectedIndex(idx);
    };
    return () => {
      delete (window as any).__IWASHERE_SEEK_PICK__;
      delete (window as any).__IWASHERE_SELECT_INDEX__;
    };
  }, [ensurePickTimeline, syncPickDomState]);

  const markReleaseUnavailable = useCallback((videoId: string) => {
    setReleases((prev) =>
      prev.map((r) => (r.id === videoId ? { ...r, embeddable: false } : r))
    );
  }, []);

  const stepToNextPlayable = useCallback(
    (direction: 1 | -1 = 1) => {
      setReleases((currentList) => {
        const len = currentList.length;
        if (len === 0) return currentList;
        setSelectedIndex((prev) => {
          let nextIdx = (((prev + direction) % len) + len) % len;
          for (let step = 1; step <= len; step++) {
            const candidate = (((prev + direction * step) % len) + len) % len;
            if (currentList[candidate]?.embeddable !== false) {
              nextIdx = candidate;
              break;
            }
          }
          carouselRef.current?.jumpToIndex(nextIdx);
          return nextIdx;
        });
        return currentList;
      });
    },
    []
  );

  const stepSelection = useCallback(
    (delta: number) => {
      if (isDetailOpen || isTransitioning) return;
      const len = releasesLenRef.current;
      if (len === 0) return;
      carouselRef.current?.stepBy(delta);
      setSelectedIndex((prev) => (((prev + delta) % len) + len) % len);
    },
    [isDetailOpen, isTransitioning]
  );

  const startRadioPlayback = useCallback(() => {
    const len = releasesLenRef.current;
    if (len === 0) return;
    setRadioMode(true);
    setSelectedIndex((prev) => {
      if (len <= 1) return 0;
      let next = Math.floor(Math.random() * len);
      if (next === prev) next = (prev + 1) % len;
      carouselRef.current?.jumpToIndex(next);
      return next;
    });
    setIsPlaying(true);
  }, []);

  const handleTrackEnded = useCallback(() => {
    const len = releasesLenRef.current;
    if (len === 0) return;
    if (radioMode && len > 1) {
      setSelectedIndex((prev) => {
        let next = Math.floor(Math.random() * len);
        if (next === prev) next = (prev + 1) % len;
        carouselRef.current?.jumpToIndex(next);
        return next;
      });
    } else {
      setSelectedIndex((prev) => {
        const next = (prev + 1) % len;
        carouselRef.current?.jumpToIndex(next);
        return next;
      });
    }
    setIsPlaying(true);
  }, [radioMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (isDetailOpen || isTransitioning)) {
        e.preventDefault();
        reversePickTransition();
        return;
      }
      if (e.key === "MediaPlayPause") {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
        return;
      }
      if (e.key === "MediaStop") {
        e.preventDefault();
        setIsPlaying(false);
        return;
      }
      if (e.key === "MediaTrackPrevious") {
        e.preventDefault();
        stepToNextPlayable(-1);
        return;
      }
      if (e.key === "MediaTrackNext") {
        e.preventDefault();
        stepToNextPlayable(1);
        return;
      }
      if ((e.key === " " || e.code === "Space") && !isTransitioning) {
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName;
        if (
          tag !== "INPUT" &&
          tag !== "TEXTAREA" &&
          tag !== "SELECT" &&
          !el?.isContentEditable
        ) {
          e.preventDefault();
          setIsPlaying((prev) => !prev);
          return;
        }
      }
      if (isDetailOpen || isTransitioning) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepSelection(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepSelection(1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        triggerPickTransition();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isDetailOpen,
    isTransitioning,
    reversePickTransition,
    stepSelection,
    stepToNextPlayable,
    triggerPickTransition,
  ]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (isDetailOpen || isTransitioning) return;
      // Section E: normalize deltaMode and drive continuous target += delta * 0.0035 with no debounce
      let dominantDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (e.deltaMode === 1) dominantDelta *= 16;
      else if (e.deltaMode === 2) dominantDelta *= window.innerHeight;
      if (Math.abs(dominantDelta) < 0.5) return;
      carouselRef.current?.addWheelDelta(dominantDelta);
    },
    [isDetailOpen, isTransitioning]
  );

  const isRankMode = config.timeline === "rank";
  const selectedRelease = releases[selectedIndex] || releases[0];
  const selectedRank = selectedRelease?.rank ?? selectedIndex + 1;
  const selectedTotal = selectedRelease?.total ?? releases.length;
  const selectedTier = getRankTier(selectedRank);

  const eyebrowCategory = selectedRelease
    ? isRankMode
      ? selectedTier.label
      : selectedRelease.genre || MONTHS_SHORT[selectedRelease.month] || "SEP"
    : "";
  const eyebrowDotColor = selectedRelease
    ? isRankMode
      ? selectedTier.color
      : getEyebrowDotColor(selectedRelease, selectedIndex)
    : "var(--accent)";
  const artistSubline = selectedRelease
    ? isRankMode
      ? `${selectedRelease.artist} · #${selectedRank} of ${selectedTotal}`
      : `${selectedRelease.artist} · added ${formatAddedNice(
          selectedRelease.addedAt,
          selectedRelease.addedLabel
        )}`
    : "";

  const handleTimelineSelect = useCallback((idx: number) => {
    carouselRef.current?.jumpToIndex(idx);
    setSelectedIndex(idx);
  }, []);

  const detailTokens = selectedRelease
    ? computeDetailTokensFromHex(selectedRelease.spineColor)
    : computeDetailTokensFromHex("#2B7A78");

  const getDetailSlotEl = useCallback(() => detailDomRefs.current.playerSlot ?? null, []);

  return (
    <>
    {/* Section C: Custom cursor mounted once at the app root, outside any route/transition wrapper */}
    <CustomCursor />
    <div
      onWheel={handleWheel}
      style={{
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        position: "relative",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "linear-gradient(180deg, var(--bg-shelf-top) 0%, var(--bg-shelf-bottom) 100%)",
        color: "var(--ink)",
        cursor: "none",
      }}
    >
      {/* Top DOM Header Layer (24px padding, one row, baseline aligned) */}
      <header
        ref={headerRef}
        style={{
          padding: "24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          position: "relative",
          zIndex: 20,
          pointerEvents: "auto",
          willChange: "transform, opacity",
        }}
      >
        {/* Left: 22px black circle with red center dot, {brand} 17px medium, 40px hairline, {tagline} mono muted */}
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div
            style={{
              width: "22px",
              height: "22px",
              borderRadius: "50%",
              backgroundColor: "var(--ink)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <span
              style={{
                width: "6px",
                height: "6px",
                borderRadius: "50%",
                backgroundColor: "var(--accent)",
              }}
            />
          </div>
          <span style={{ fontSize: "17px", fontWeight: 500, letterSpacing: "-0.01em" }}>
            {config.brand}
          </span>
          <span
            style={{
              width: "40px",
              height: "1px",
              backgroundColor: "var(--hairline-strong)",
              display: "inline-block",
            }}
          />
          <span className="mono-label" style={{ color: "var(--muted)" }}>
            {config.tagline}
          </span>
        </div>

        {/* Center: Section B Play Control — "● ON THE PLATTER —— S26-051 TITLE ▶/❚❚" + 2px progress seek line */}
        {selectedRelease && (
          <div
            className="header-center-platter"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "stretch",
              gap: "5px",
              minWidth: 0,
            }}
          >
            <button
              type="button"
              onClick={() => setIsPlaying((prev) => !prev)}
              data-interactive="true"
              aria-label={isPlaying ? "Pause current track" : "Play current track"}
              style={{
                background: "transparent",
                border: "none",
                padding: 0,
                display: "flex",
                alignItems: "center",
                gap: "12px",
                minWidth: 0,
                cursor: "pointer",
                color: "var(--ink)",
                textAlign: "left",
              }}
            >
              <span
                className={isPlaying ? "platter-live-dot-playing" : ""}
                style={{
                  width: "5px",
                  height: "5px",
                  borderRadius: "50%",
                  backgroundColor: "var(--accent)",
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
              <span className="mono-label" style={{ color: "var(--muted)", flexShrink: 0 }}>
                ON THE PLATTER
              </span>
              <span
                style={{
                  width: "40px",
                  height: "1px",
                  backgroundColor: "var(--hairline-strong)",
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
              <div ref={headerPlatterTextRef} style={{ minWidth: 0, display: "flex", alignItems: "center" }}>
                <OverlappingText
                  text={`${selectedRelease.code} ${selectedRelease.title.toUpperCase()}`}
                  className="mono-label"
                  scrambleMono
                  align="left"
                  style={{
                    maxWidth: "280px",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <span
                className="mono-label"
                style={{
                  color: isPlaying ? "var(--accent)" : "var(--ink)",
                  fontSize: "10px",
                  lineHeight: 1,
                  flexShrink: 0,
                  marginLeft: "2px",
                }}
              >
                {isPlaying ? "❚❚" : "▶"}
              </span>
            </button>

            {/* 2px progress line (accent red at 100%, 25% opacity track) clickable to seek */}
            <div
              role="slider"
              aria-label="Track playback progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(playProgress * 100)}
              tabIndex={0}
              data-interactive="true"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(
                  0,
                  Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
                );
                setPlayProgress(ratio);
                seekToRef.current?.(ratio);
                if (!isPlaying) setIsPlaying(true);
              }}
              style={{
                width: "100%",
                height: "2px",
                backgroundColor: "rgba(229, 72, 77, 0.25)",
                position: "relative",
                cursor: "pointer",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${(playProgress * 100).toFixed(2)}%`,
                  height: "100%",
                  backgroundColor: "var(--accent)",
                  transition: "width 0.2s linear",
                }}
              />
            </div>
          </div>
        )}

        {/* Right: Releases, Artists, Radio at 13px + asymmetric two-line hamburger */}
        <div style={{ display: "flex", alignItems: "center", gap: "24px" }}>
          <nav
            className="header-nav-links"
            style={{ display: "flex", alignItems: "center", gap: "20px", fontSize: "13px" }}
          >
            <a
              href="#releases"
              onClick={(e) => e.preventDefault()}
              style={{ color: "var(--ink)", textDecoration: "none", fontWeight: 500 }}
            >
              Releases
            </a>
            <a
              href="#artists"
              onClick={(e) => e.preventDefault()}
              style={{ color: "var(--muted)", textDecoration: "none" }}
            >
              Artists
            </a>
            <a
              href="#radio"
              onClick={(e) => {
                e.preventDefault();
                startRadioPlayback();
              }}
              style={{
                color: radioMode ? "var(--accent)" : "var(--muted)",
                textDecoration: "none",
                fontWeight: radioMode ? 500 : 400,
              }}
            >
              Radio
            </a>
          </nav>

          <button
            aria-label="Menu"
            style={{
              background: "transparent",
              border: "none",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
              gap: "5px",
              cursor: "pointer",
              padding: "4px",
            }}
          >
            <span
              style={{
                width: "20px",
                height: "1.5px",
                backgroundColor: "var(--ink)",
                display: "block",
              }}
            />
            <span
              style={{
                width: "13px",
                height: "1.5px",
                backgroundColor: "var(--ink)",
                display: "block",
              }}
            />
          </button>
        </div>
      </header>

      {/* Center Stage: Full-bleed WebGL 3D Curved Shelf (inset: 0 always so canvas never resizes on click) */}
      <main
        ref={canvasMainRef}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 5,
        }}
      >
        {loading && (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <div className="mono-label" style={{ color: "var(--muted)" }}>
              LOADING 3D DISC ARCHIVE...
            </div>
          </div>
        )}

        {error && (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "24px",
            }}
          >
            <div
              style={{
                maxWidth: "520px",
                padding: "32px",
                border: "1px solid var(--accent)",
                background: "rgba(229, 72, 77, 0.06)",
              }}
            >
              <div className="mono-label" style={{ color: "var(--accent)", marginBottom: "8px" }}>
                ● ARCHIVE UNAVAILABLE
              </div>
              <p style={{ fontSize: "15px", marginBottom: "8px" }}>{error}</p>
            </div>
          </div>
        )}

        {!loading && !error && releases.length > 0 && (
          webglSupported ? (
            <ShelfScene
              releases={releases}
              croppedCovers={croppedCovers}
              selectedIndex={selectedIndex}
              onSelectIndex={setSelectedIndex}
              onCarouselFrame={onCarouselFrame}
              onHoverSpine={handleHoverSpine}
              onClickSelectedCover={triggerPickTransition}
              onVinylScreenSync={syncPickDomState}
              pickAnimRef={pickAnimRef}
              carouselRef={carouselRef}
              isPlaying={isPlaying}
              reducedMotion={reducedMotion}
              frozen={isCanvasFrozen}
            />
          ) : (
            <Shelf2DFallback
              releases={releases}
              croppedCovers={croppedCovers}
              selectedIndex={selectedIndex}
              onSelectIndex={setSelectedIndex}
              onOpenDetail={triggerPickTransition}
            />
          )
        )}
      </main>

      {/* Cursor Tooltip Pill when hovering a spine: "007 · TITLE" */}
      {hoveredSpine && !isTransitioning && !isDetailOpen && (
        <div
          ref={tooltipRef}
          className="spine-tooltip-pill"
          style={{
            left: 0,
            top: 0,
            transform: `translate3d(${hoveredSpine.x + 14}px, ${hoveredSpine.y}px, 0) translateY(-50%)`,
          }}
        >
          {hoveredSpine.codeNumber} · {hoveredSpine.title}
        </div>
      )}

      {/* Bottom DOM Controls + 2026 Timeline + Footer Layer */}
      <div
        ref={bottomClusterRef}
        style={{
          position: "relative",
          zIndex: 20,
          pointerEvents: "none",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
        }}
      >
        {/* Bottom Control Cluster (centered above timeline, arrows ~320px out from center on 1440 layout) */}
        {selectedRelease && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: "100%",
              padding: "0 24px",
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: "680px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "16px",
              }}
            >
              {/* Left Circular Arrow Button (←) */}
              <button
                ref={leftArrowRef}
                type="button"
                aria-label="Previous release"
                className="shelf-arrow-btn"
                onClick={() => stepSelection(-1)}
                style={{ pointerEvents: "auto" }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M12.5 8H3.5M3.5 8L7.5 4M3.5 8L7.5 12"
                    stroke="currentColor"
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>

              {/* Center Info Block with Continuous Blur/Shift + Overlapping Transitions */}
              <div
                ref={centerInfoBlurRef}
                aria-live="polite"
                onClick={triggerPickTransition}
                data-interactive="true"
                style={{
                  textAlign: "center",
                  minWidth: 0,
                  flex: 1,
                  pointerEvents: "auto",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  cursor: "pointer",
                  willChange: "transform, filter, opacity",
                }}
              >
                {/* Eyebrow: colored mood/genre dot + "S26-006 — MAR" */}
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "8px",
                    marginBottom: "6px",
                  }}
                >
                  <span
                    style={{
                      width: "6px",
                      height: "6px",
                      borderRadius: "50%",
                      backgroundColor: eyebrowDotColor,
                      transition: "background-color 0.35s var(--ease-move)",
                      display: "inline-block",
                      flexShrink: 0,
                    }}
                  />
                  <OverlappingText
                    text={`${selectedRelease.code} — ${eyebrowCategory}`}
                    className="mono-label"
                    scrambleMono
                    style={{ color: "var(--ink)" }}
                  />
                </div>

                {/* Release Title in 15px medium, centered */}
                <div
                  style={{
                    fontSize: "15px",
                    fontWeight: 500,
                    color: "var(--ink)",
                    marginBottom: "3px",
                    width: "100%",
                    display: "flex",
                    justifyContent: "center",
                  }}
                >
                  <OverlappingText
                    text={selectedRelease.title}
                    style={{ maxWidth: "460px" }}
                  />
                </div>

                {/* Artist · #k of N (rank mode) or Artist · added 14 Mar (calendar mode) in 14px muted */}
                <div
                  style={{
                    fontSize: "14px",
                    color: "var(--muted)",
                    width: "100%",
                    display: "flex",
                    justifyContent: "center",
                  }}
                >
                  <OverlappingText
                    text={artistSubline}
                    style={{ maxWidth: "460px" }}
                  />
                </div>
              </div>

              {/* Right Circular Arrow Button (→) */}
              <button
                ref={rightArrowRef}
                type="button"
                aria-label="Next release"
                className="shelf-arrow-btn"
                onClick={() => stepSelection(1)}
                style={{ pointerEvents: "auto" }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M3.5 8H12.5M12.5 8L8.5 4M12.5 8L8.5 12"
                    stroke="currentColor"
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* Timeline Ruler (Rank Ruler or 2026 Calendar Timeline) */}
        {!loading && !error && releases.length > 0 && (
          <div ref={timelineWrapRef} style={{ willChange: "transform, opacity" }}>
            <Timeline2026
              releases={releases}
              selectedIndex={selectedIndex}
              onSelectIndex={handleTimelineSelect}
              isPlaying={isPlaying}
              playProgress={playProgress}
            />
          </div>
        )}

        {/* Footer (24px horizontal padding) */}
        <footer
          ref={footerRef}
          style={{
            padding: "4px 24px 20px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            pointerEvents: "auto",
            willChange: "transform, opacity",
          }}
        >
          <span className="mono-tiny" style={{ color: "var(--muted)" }}>
            © 2026 {config.brand}
          </span>
          <div style={{ display: "flex", gap: "16px" }}>
            {config.socialLinks.instagram && (
              <a
                href={config.socialLinks.instagram}
                target="_blank"
                rel="noreferrer"
                className="mono-tiny"
                style={{ color: "var(--muted)", textDecoration: "none" }}
              >
                INSTAGRAM
              </a>
            )}
            {config.socialLinks.bandcamp && (
              <a
                href={config.socialLinks.bandcamp}
                target="_blank"
                rel="noreferrer"
                className="mono-tiny"
                style={{ color: "var(--muted)", textDecoration: "none" }}
              >
                BANDCAMP
              </a>
            )}
          </div>
        </footer>
      </div>

      {/* Part 2d: Full-screen Detail Page Layer revealed ONLY through the label centre hole clip-path */}
      <div
        ref={wipeOverlayRef}
        style={
          {
            "--cx": "893px",
            "--cy": "405px",
            "--r": "0px",
            position: "fixed",
            inset: 0,
            zIndex: 40,
            visibility: "hidden",
            pointerEvents: "none",
            clipPath: "circle(var(--r) at var(--cx) var(--cy))",
            background: `radial-gradient(circle at 72% 46%, hsl(${detailTokens.hue}, 18%, 90%) 0%, ${detailTokens.detailBg} 62%)`,
            display: "flex",
            flexDirection: "column",
            willChange: "clip-path",
          } as React.CSSProperties
        }
      >
        <DetailPage
          releases={releases}
          selectedIndex={selectedIndex}
          croppedCovers={croppedCovers}
          isVisible={true}
          isScrollEnabled={isDetailOpen}
          isPlaying={isPlaying}
          onTogglePlay={() => setIsPlaying((prev) => !prev)}
          onSelectIndexWithCrossfade={(newIdx) => {
            carouselRef.current?.jumpToIndex(newIdx);
            setSelectedIndex(newIdx);
            setIsPlaying(true);
          }}
          onBackToShelf={reversePickTransition}
          onNextOnShelf={handleNextOnShelfFromDetail}
          onStartRadio={startRadioPlayback}
          reducedMotion={reducedMotion}
          detailDomRefs={detailDomRefs}
        />
      </div>

      {/* Part 2d: Near-black #111 ring div centered at (--cx, --cy) with diameter 2*--r and border max(3px, 0.04*r) */}
      <div
        ref={ringOverlayRef}
        aria-hidden="true"
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          width: "26px",
          height: "26px",
          borderRadius: "50%",
          borderStyle: "solid",
          borderColor: "#111111",
          borderWidth: "3px",
          boxSizing: "border-box",
          pointerEvents: "none",
          visibility: "hidden",
          zIndex: 45,
          willChange: "transform, width, height, border-width",
        }}
      />

      {/* Persistent YouTube IFrame Player (mounted once at app root; visible docked >=200x200 frame when active) */}
      {!loading && !error && selectedRelease && (
        <DockedMiniPlayer
          release={selectedRelease}
          isPlaying={isPlaying}
          radioMode={radioMode}
          onPlayStateChange={setIsPlaying}
          onEnded={handleTrackEnded}
          onPrev={() => {
            if (isPlaying) stepToNextPlayable(-1);
          }}
          onNext={() => {
            if (isPlaying) stepToNextPlayable(1);
          }}
          onProgress={(cur, dur) => {
            const effDur = dur || selectedRelease.durationSec || 200;
            setPlayProgress(Math.max(0, Math.min(1, cur / Math.max(1, effDur))));
          }}
          onMarkUnavailable={markReleaseUnavailable}
          seekToRef={seekToRef}
          isDetailOpen={isDetailOpen}
          isTransitioning={isTransitioning}
          detailBg={detailTokens.detailBg}
          getDetailSlotEl={getDetailSlotEl}
          onToggleRadio={() => {
            if (!radioMode) {
              startRadioPlayback();
            } else {
              setRadioMode(false);
            }
          }}
        />
      )}

      {/* Responsive Media Queries & Live Dot Pulse */}
      <style>{`
        @keyframes platterDotPulse {
          0%, 100% {
            transform: scale(1);
            opacity: 1;
            box-shadow: 0 0 0 0 rgba(229, 72, 77, 0.55);
          }
          50% {
            transform: scale(1.38);
            opacity: 0.85;
            box-shadow: 0 0 0 5px rgba(229, 72, 77, 0);
          }
        }
        .platter-live-dot-playing {
          animation: platterDotPulse 1.4s ease-in-out infinite;
        }
        @media (max-width: 1180px) and (max-height: 700px) {
          .detail-left-col,
          .detail-right-stage {
            transform: scale(0.82);
            transform-origin: top left;
          }
        }
        @media (max-width: 900px) {
          .header-center-platter,
          .header-nav-links {
            display: none !important;
          }
        }
      `}</style>
    </div>
    </>
  );
}
