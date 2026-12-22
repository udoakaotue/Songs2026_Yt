import React, { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { config, getRankTier } from "../../config";
import type { Release } from "../../types/release";
import { computeDetailTokensFromHex } from "../../utils/coverAnalysis";
import {
  getFrontCoverTexture,
  getVinylTexture,
  onCanvasFontsUpdated,
} from "../../utils/shelfTextures";

gsap.registerPlugin(ScrollTrigger);

const MONTHS_SHORT = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

const MONTHS_TITLE = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return "3:24";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatPillDate(iso: string, fallback: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return `${fallback} 2026`;
  const day = String(d.getUTCDate()).padStart(2, "0");
  const mon = MONTHS_SHORT[d.getUTCMonth()] || "MAR";
  return `${day} ${mon} 2026`;
}

function formatShortAdded(iso: string, fallback: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return `${d.getUTCDate()} ${MONTHS_TITLE[d.getUTCMonth()] || "Sep"}`;
}

function getDefaultCaption(
  release: Release,
  selectedIndex: number,
  total: number
): string {
  if (release.caption && release.caption.trim()) {
    return release.caption.trim();
  }
  const rank = release.rank || selectedIndex + 1;
  const totalCount = release.total || Math.max(1, total);
  if (config.timeline === "rank") {
    return `Number ${rank} of ${totalCount} in my ${config.playlistName}.`;
  }
  const dateLabel = formatShortAdded(release.addedAt, release.addedLabel);
  return `Added to ${config.tagline.toLowerCase()} on ${dateLabel}. Song ${
    selectedIndex + 1
  } of ${Math.max(1, total)}.`;
}

export interface DetailDomRefs {
  backBtn: HTMLButtonElement | null;
  topRight: HTMLDivElement | null;
  eyebrow: HTMLDivElement | null;
  artistInner: HTMLSpanElement | null;
  titleLine1Inner: HTMLSpanElement | null;
  titleLine2Inner: HTMLSpanElement | null;
  trackHairline: HTMLDivElement | null;
  trackRows: (HTMLDivElement | null)[];
  playPill: HTMLButtonElement | null;
  footnote: HTMLAnchorElement | null;
  coverRig: HTMLDivElement | null;
  coverBox: HTMLDivElement | null;
  coverShadow: HTMLDivElement | null;
  vinylOffset: HTMLDivElement | null;
  vinylDisc: HTMLDivElement | null;
  playerSlot?: HTMLDivElement | null;
}

interface DetailPageProps {
  releases: Release[];
  selectedIndex: number;
  croppedCovers: Record<string, string>;
  isVisible: boolean;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSelectIndexWithCrossfade: (newIndex: number) => void;
  onBackToShelf: () => void;
  onNextOnShelf?: (nextIndex: number) => void;
  onStartRadio?: () => void;
  reducedMotion?: boolean;
  detailCoverTargetRef?: React.RefObject<HTMLDivElement>;
  detailVinylTargetRef?: React.RefObject<HTMLDivElement>;
  detailDomRefs?: React.MutableRefObject<DetailDomRefs>;
  hideStageDuringFlight?: boolean;
  isScrollEnabled?: boolean;
}

export default function DetailPage({
  releases,
  selectedIndex,
  croppedCovers,
  isVisible,
  isPlaying,
  onTogglePlay,
  onSelectIndexWithCrossfade,
  onBackToShelf,
  onNextOnShelf,
  onStartRadio: _onStartRadio,
  reducedMotion = false,
  detailCoverTargetRef,
  detailVinylTargetRef,
  detailDomRefs,
  hideStageDuringFlight = false,
  isScrollEnabled = isVisible,
}: DetailPageProps) {
  const release = releases[selectedIndex] || releases[0];
  const nextIndex = releases.length > 0 ? (selectedIndex + 1) % releases.length : 0;
  const nextRelease = releases[nextIndex];
  const croppedUrl = release ? croppedCovers[release.id] : undefined;
  const nextCoverSrc = nextRelease
    ? croppedCovers[nextRelease.id] ||
      `/api/cover?url=${encodeURIComponent(nextRelease.coverUrl)}`
    : "";

  const [hoveredTrackIdx, setHoveredTrackIdx] = useState<number | null>(null);
  const [switchingSong, setSwitchingSong] = useState<boolean>(false);
  const [showNextStrip, setShowNextStrip] = useState<boolean>(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollTrackRef = useRef<HTMLDivElement>(null);
  const coverCanvasRef = useRef<HTMLCanvasElement>(null);
  const vinylCanvasRef = useRef<HTMLCanvasElement>(null);
  const tiltRigRef = useRef<HTMLDivElement>(null);
  const floatRigRef = useRef<HTMLDivElement>(null);
  const vinylOffsetRef = useRef<HTMLDivElement>(null);
  const vinylDiscRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const activeBarRef = useRef<HTMLSpanElement>(null);
  const trackRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const nextStripRef = useRef<HTMLDivElement>(null);

  const targetTiltRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const currentTiltRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const spinAngleRef = useRef<number>(0);
  const scrollProgressRef = useRef<number>(0);

  useEffect(() => {
    if (!isVisible) {
      setShowNextStrip(false);
      scrollProgressRef.current = 0;
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    }
  }, [isVisible]);

  // Phase 6 (G): Lenis smooth scrolling (lerp: 0.085) + GSAP ScrollTrigger pinned 220vh stage
  // Mounted once transition finishes (isScrollEnabled) so ScrollTrigger.refresh() never blocks the wipe animation
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const track = scrollTrackRef.current;
    if (!scroller || !track || !isScrollEnabled) return;

    const lenis = new Lenis({
      wrapper: scroller,
      content: track,
      lerp: 0.085,
      smoothWheel: true,
    });

    const onLenisScroll = () => ScrollTrigger.update();
    lenis.on("scroll", onLenisScroll);

    const tickerCb = (time: number) => {
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(tickerCb);

    const st = ScrollTrigger.create({
      scroller,
      trigger: track,
      start: "top top",
      end: "bottom bottom",
      scrub: 0.8,
      onUpdate: (self) => {
        const p = self.progress;
        scrollProgressRef.current = p;

        // Title shifts -2vw while staying tucked behind the higher-z-index 3D cover
        if (titleRef.current) {
          titleRef.current.style.transform = `translate3d(${(-p * 2).toFixed(3)}vw, 0, 0)`;
        }

        // Ghost number: translateY 0 -> -10vh, opacity 0.5 -> 1.0
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate3d(0, ${(-p * 10).toFixed(2)}vh, 0)`;
          ghostRef.current.style.opacity = `${(0.5 + p * 0.5).toFixed(3)}`;
        }

        // Vinyl slide-out: 55% -> 88%
        if (vinylOffsetRef.current) {
          vinylOffsetRef.current.style.transition =
            p > 0.005 ? "none" : "left 0.72s cubic-bezier(0.22, 1, 0.36, 1) 0.14s";
          const leftPct = 55 + p * 33;
          vinylOffsetRef.current.style.left = `${leftPct.toFixed(2)}%`;
        }

        // Tracklist (p = 0.3 -> 0.7): rows go 50% -> 100% ink sequentially
        const tNorm = Math.max(0, Math.min(1, (p - 0.3) / 0.4));
        trackRowRefs.current.forEach((row, idx) => {
          if (!row) return;
          const rowStart = idx * 0.14;
          const rowP = Math.max(0, Math.min(1, (tNorm - rowStart) / 0.45));
          row.style.opacity = `${(0.5 + rowP * 0.5).toFixed(3)}`;
        });

        // Active row (01) left-edge 2px accent bar grows scaleY 0 -> 1
        if (activeBarRef.current) {
          const barP = Math.max(0, Math.min(1, (p - 0.15) / 0.4));
          activeBarRef.current.style.transform = `scaleY(${barP.toFixed(3)})`;
        }

        // "NEXT ON THE SHELF →" strip rises at p > 0.85
        const stripVisible = p > 0.85;
        setShowNextStrip((prev) => (prev !== stripVisible ? stripVisible : prev));
      },
    });

    ScrollTrigger.refresh();

    return () => {
      st.kill();
      gsap.ticker.remove(tickerCb);
      lenis.off("scroll", onLenisScroll);
      lenis.destroy();
    };
  }, [isScrollEnabled, selectedIndex]);

  // Sync procedural 1:1 front cover & grooved vinyl canvases
  useEffect(() => {
    if (!release) return;

    const copyTexToCanvas = (
      srcCanvas: HTMLCanvasElement,
      dstCanvas: HTMLCanvasElement | null
    ) => {
      if (!dstCanvas || !srcCanvas) return;
      if (dstCanvas.width !== srcCanvas.width) dstCanvas.width = srcCanvas.width;
      if (dstCanvas.height !== srcCanvas.height) dstCanvas.height = srcCanvas.height;
      const ctx = dstCanvas.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, dstCanvas.width, dstCanvas.height);
        ctx.drawImage(srcCanvas, 0, 0);
      }
    };

    const frontTex = getFrontCoverTexture(release, croppedUrl, false);
    const vinylTex = getVinylTexture(release);

    copyTexToCanvas(frontTex.image as HTMLCanvasElement, coverCanvasRef.current);
    copyTexToCanvas(vinylTex.image as HTMLCanvasElement, vinylCanvasRef.current);

    const t1 = setTimeout(() => {
      copyTexToCanvas(frontTex.image as HTMLCanvasElement, coverCanvasRef.current);
      copyTexToCanvas(vinylTex.image as HTMLCanvasElement, vinylCanvasRef.current);
    }, 250);
    const t2 = setTimeout(() => {
      copyTexToCanvas(frontTex.image as HTMLCanvasElement, coverCanvasRef.current);
      copyTexToCanvas(vinylTex.image as HTMLCanvasElement, vinylCanvasRef.current);
    }, 750);
    const unsubFonts = onCanvasFontsUpdated(() => {
      copyTexToCanvas(frontTex.image as HTMLCanvasElement, coverCanvasRef.current);
      copyTexToCanvas(vinylTex.image as HTMLCanvasElement, vinylCanvasRef.current);
    });

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      unsubFonts();
    };
  }, [release, croppedUrl]);

  // 60fps animation loop: mouse tilt (±6°) additive with ScrollTrigger cover tilt/scale,
  // gentle vertical float, and continuous vinyl spin (1.6x faster when scrolled).
  useEffect(() => {
    if (!isVisible) return;
    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      currentTiltRef.current.x +=
        (targetTiltRef.current.x - currentTiltRef.current.x) * 0.08;
      currentTiltRef.current.y +=
        (targetTiltRef.current.y - currentTiltRef.current.y) * 0.08;

      const p = scrollProgressRef.current;
      // ScrollTrigger additive cover motion: rotateY -8° -> -20°, rotateX 3° -> 0°, scale 1 -> 1.06
      const baseRotY = -8 - p * 12 + currentTiltRef.current.y;
      const baseRotX = 3 * (1 - p) + currentTiltRef.current.x;
      const coverScale = 1 + p * 0.06;

      if (tiltRigRef.current && isScrollEnabled) {
        tiltRigRef.current.style.transform = `scale(${coverScale.toFixed(
          4
        )}) rotateY(${baseRotY.toFixed(2)}deg) rotateX(${baseRotX.toFixed(2)}deg)`;
      }

      const breathPhase = Math.sin(now * 0.0018);
      const floatY = reducedMotion || !isScrollEnabled ? 0 : breathPhase * 5.5;
      if (floatRigRef.current && isScrollEnabled) {
        floatRigRef.current.style.transform = `translate3d(0, ${floatY.toFixed(
          2
        )}px, 0)`;
      }

      if ((!reducedMotion || isPlaying) && isScrollEnabled) {
        const speedMult = 1 + p * 0.6;
        const periodSec = (isPlaying ? 1.8 : 1.8) / speedMult;
        spinAngleRef.current =
          (spinAngleRef.current + (360 / periodSec) * dt) % 360;
        if (vinylDiscRef.current) {
          vinylDiscRef.current.style.transform = `rotate(${spinAngleRef.current.toFixed(
            2
          )}deg)`;
        }
      }

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [isVisible, isPlaying, reducedMotion, isScrollEnabled]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const nx = (e.clientX / window.innerWidth) * 2 - 1;
    const ny = (e.clientY / window.innerHeight) * 2 - 1;
    targetTiltRef.current.y = nx * 6;
    targetTiltRef.current.x = -ny * 6;
  };

  const handleMouseLeave = () => {
    targetTiltRef.current.x = 0;
    targetTiltRef.current.y = 0;
  };

  const handleTrackRowClick = (rowIdx: number) => {
    if (rowIdx === 0) {
      onTogglePlay();
      return;
    }
    if (releases.length === 0) return;
    const nextIdx = (selectedIndex + rowIdx) % releases.length;
    setSwitchingSong(true);
    setTimeout(() => {
      onSelectIndexWithCrossfade(nextIdx);
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
      }
      setTimeout(() => setSwitchingSong(false), 60);
    }, 175);
  };

  const detailTokens = useMemo(
    () =>
      release
        ? computeDetailTokensFromHex(release.spineColor)
        : computeDetailTokensFromHex("#2B7A78"),
    [release]
  );

  if (!release) return null;

  const isRankMode = config.timeline === "rank";
  const rank = release.rank || selectedIndex + 1;
  const totalCount = release.total || Math.max(1, releases.length);
  const rankTier = getRankTier(rank);

  const eyebrowCategory =
    release.genre || MONTHS_SHORT[release.month] || "MAR";
  const ghostNumber = String(rank).padStart(3, "0");
  const captionText = getDefaultCaption(release, selectedIndex, releases.length);
  const titleWords = release.title.split(" ");
  const midWord = Math.max(1, Math.ceil(titleWords.length / 2));
  const titleLine1 =
    titleWords.length <= 2
      ? release.title
      : titleWords.slice(0, midWord).join(" ");
  const titleLine2 =
    titleWords.length <= 2 ? "" : titleWords.slice(midWord).join(" ");
  const totalSec = release.tracks.reduce(
    (sum, tr) => sum + (tr.durationSec || 200),
    0
  );
  const totalMinutes = Math.max(1, Math.round(totalSec / 60));

  return (
    <div
      ref={scrollContainerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className="detail-scroll-root"
      style={{
        width: "100%",
        height: "100%",
        overflowY: "auto",
        overflowX: "hidden",
        position: "relative",
        background: `radial-gradient(circle at 72% 46%, hsl(${detailTokens.hue}, 18%, 90%) 0%, ${detailTokens.detailBg} 62%)`,
        color: "var(--ink)",
      }}
    >
      {/* 220vh Pinned ScrollTrack (Section G) */}
      <div
        ref={scrollTrackRef}
        style={{
          position: "relative",
          width: "100%",
          minHeight: "220vh",
        }}
      >
        <div
          style={{
            position: "sticky",
            top: 0,
            width: "100%",
            minHeight: "100vh",
            overflow: "hidden",
          }}
        >
          {/* Huge 3-Digit Ghost Index Number (Part 2d & 3: static at final opacity 0.48 so it is already visible inside the hole) */}
          <div
            ref={ghostRef}
            aria-hidden="true"
            className="detail-ghost-number"
            style={{
              position: "fixed",
              right: "4%",
              bottom: "24px",
              fontFamily: "var(--font-ui)",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              fontSize: "clamp(200px, 23vw, 340px)",
              lineHeight: 0.84,
              letterSpacing: "-0.045em",
              color: detailTokens.detailGhost,
              opacity: 0.48,
              pointerEvents: "none",
              userSelect: "none",
              zIndex: 1,
            }}
          >
            {ghostNumber}
          </div>

          {/* Top Bar (Left Back Pill: 2.25–2.50, Right Brand —— Code: 2.45–2.80) */}
          <header
            className="detail-topbar"
            style={{
              position: "sticky",
              top: 0,
              zIndex: 30,
              padding: "28px 40px 20px 40px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              background: `linear-gradient(180deg, ${detailTokens.detailBg} 68%, rgba(255,255,255,0) 100%)`,
            }}
          >
            <button
              ref={(el) => {
                if (detailDomRefs) detailDomRefs.current.backBtn = el;
              }}
              type="button"
              onClick={onBackToShelf}
              data-interactive="true"
              className="detail-back-pill"
              style={{
                border: "1px solid rgba(17, 17, 17, 0.16)",
                background: "rgba(255, 255, 255, 0.48)",
                borderRadius: "999px",
                padding: "9px 18px",
                fontFamily: "var(--font-ui)",
                fontWeight: 500,
                fontSize: "10.5px",
                letterSpacing: "0.14em",
                fontVariantNumeric: "tabular-nums",
                textTransform: "uppercase",
                color: "var(--ink)",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                opacity: 0,
                transform: "translate3d(0, 6px, 0)",
                transition:
                  "background-color 0.25s var(--ease-move), color 0.25s var(--ease-move), border-color 0.25s var(--ease-move)",
              }}
            >
              <span style={{ fontSize: "12px", lineHeight: 1 }}>×</span>
              <span>BACK TO THE SHELF</span>
            </button>

            <div
              ref={(el) => {
                if (detailDomRefs) detailDomRefs.current.topRight = el;
              }}
              className="mono-label detail-topbar-meta"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "12px",
                color: "var(--muted)",
                opacity: 0,
                transform: "translate3d(0, 6px, 0)",
              }}
            >
              <span>{config.brand.toUpperCase()}</span>
              <span
                aria-hidden="true"
                className="detail-topbar-divider"
                style={{
                  width: "28px",
                  height: "1px",
                  backgroundColor: "rgba(17, 17, 17, 0.24)",
                  display: "inline-block",
                }}
              />
              <span style={{ color: "var(--ink)" }}>{release.code}</span>
            </div>
          </header>

          {/* Main Two-Column Content Area */}
          <div
            className="detail-main-grid"
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              width: "100%",
              minHeight: "calc(100vh - 84px)",
              position: "relative",
              zIndex: 10,
              opacity: switchingSong ? 0 : 1,
              transform: switchingSong ? "translateY(6px)" : "translateY(0)",
              transition:
                "opacity 0.22s var(--ease-move), transform 0.22s var(--ease-move)",
            }}
          >
            {/* Left Column */}
            <div
              className="detail-left-col"
              style={{
                width: "46%",
                marginLeft: "72px",
                paddingTop: "14px",
                paddingBottom: "84px",
                position: "relative",
                zIndex: 10,
              }}
            >
              {/* 1. Eyebrow (2.45–2.80: opacity 0 -> 1, y 6px -> 0) */}
              <div
                ref={(el) => {
                  if (detailDomRefs) detailDomRefs.current.eyebrow = el;
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "8px",
                  marginBottom: "18px",
                  opacity: 0,
                  transform: "translate3d(0, 6px, 0)",
                }}
              >
                <span
                  style={{
                    width: "6px",
                    height: "6px",
                    borderRadius: "50%",
                    backgroundColor: isRankMode ? rankTier.color : detailTokens.detailBtn,
                    display: "inline-block",
                  }}
                />
                <span
                  className="mono-label"
                  style={{ color: "var(--muted)" }}
                >
                  {isRankMode
                    ? `RANK #${rank} · ${config.tagline}`
                    : `${eyebrowCategory} · 2026`}
                </span>
              </div>

              {/* 2. Artist Line (2.45–2.85: masked reveal rising from translateY(100%) to 0, expo.out) */}
              <div
                style={{
                  fontSize: "20px",
                  fontWeight: 400,
                  lineHeight: 1.25,
                  letterSpacing: "-0.01em",
                  color: "rgba(17, 17, 17, 0.68)",
                  marginBottom: "8px",
                  overflow: "hidden",
                  paddingBottom: "0.08em",
                }}
              >
                <span
                  ref={(el) => {
                    if (detailDomRefs) detailDomRefs.current.artistInner = el;
                  }}
                  style={{
                    display: "inline-block",
                    transform: "translate3d(0, 108%, 0)",
                  }}
                >
                  {release.artist}
                </span>
              </div>

              {/* 3. Huge Display Title Lines (2.45–2.85: masked line-by-line reveal, 60ms stagger, ~35% revealed at t = 2.50) */}
              <h1
                ref={titleRef}
                className="display-title detail-huge-title"
                style={{
                  fontSize: "clamp(56px, 6.6vw, 104px)",
                  fontWeight: 600,
                  lineHeight: 0.96,
                  letterSpacing: "-0.038em",
                  color: "var(--ink)",
                  marginBottom: "18px",
                  width: "118%",
                  maxWidth: "680px",
                }}
              >
                <span
                  className="detail-title-line"
                  style={{
                    display: "block",
                    overflow: "hidden",
                    paddingBottom: "0.1em",
                    marginBottom: "-0.1em",
                    whiteSpace: "nowrap",
                    textOverflow: "ellipsis",
                  }}
                >
                  <span
                    ref={(el) => {
                      if (detailDomRefs) detailDomRefs.current.titleLine1Inner = el;
                    }}
                    style={{
                      display: "inline-block",
                      transform: "translate3d(0, 108%, 0)",
                    }}
                  >
                    {titleLine1}
                  </span>
                </span>

                {titleLine2 && (
                  <span
                    className="detail-title-line"
                    style={{
                      display: "block",
                      overflow: "hidden",
                      paddingBottom: "0.1em",
                      marginBottom: "-0.1em",
                      whiteSpace: "nowrap",
                      textOverflow: "ellipsis",
                    }}
                  >
                    <span
                      ref={(el) => {
                        if (detailDomRefs) detailDomRefs.current.titleLine2Inner = el;
                      }}
                      style={{
                        display: "inline-block",
                        transform: "translate3d(0, 108%, 0)",
                      }}
                    >
                      {titleLine2}
                    </span>
                  </span>
                )}
              </h1>

              {/* 4. Meta / Spec Line (Part 2d & Part 3: does NOT animate; revealed by the circle hole at t = 1.80) */}
              <div
                className="mono-tiny"
                style={{
                  color: "var(--muted)",
                  marginBottom: "18px",
                  opacity: 1,
                }}
              >
                {isRankMode ? (
                  <>
                    RANK {String(rank).padStart(2, "0")} OF {totalCount} &nbsp;/&nbsp;{" "}
                    {formatDuration(release.durationSec)} &nbsp;/&nbsp; {rankTier.label}
                  </>
                ) : (
                  <>
                    {release.tracks.length} TRACKS &nbsp;/&nbsp; {totalMinutes} MIN &nbsp;/&nbsp; BLACK DISC &nbsp;·&nbsp;{" "}
                    {formatPillDate(release.addedAt, release.addedLabel)}
                  </>
                )}
              </div>

              {/* 5. Short Editorial Blurb (Part 2d & Part 3: static on detail page) */}
              <p
                style={{
                  fontSize: "15.5px",
                  lineHeight: 1.48,
                  maxWidth: "450px",
                  color: "rgba(17, 17, 17, 0.76)",
                  marginBottom: "18px",
                  opacity: 1,
                }}
              >
                {release.blurb}
              </p>

              {/* 6. Tracklist (2.65–3.15: opacity 0 -> 1, y 12px -> 0, 50ms stagger, power3.out) */}
              <div
                style={{
                  maxWidth: "368px",
                  marginBottom: "20px",
                }}
              >
                <div
                  ref={(el) => {
                    if (detailDomRefs) detailDomRefs.current.trackHairline = el;
                  }}
                  style={{ opacity: 0 }}
                >
                  {isRankMode && (
                    <div
                      className="mono-tiny"
                      style={{ color: "var(--muted)", marginBottom: "8px" }}
                    >
                      NEXT IN THE RANKING
                    </div>
                  )}
                  <div className="hairline-h" />
                </div>

                {release.tracks.map((tr, idx) => {
                  const isRowHovered = hoveredTrackIdx === idx;
                  const isCurrentRow = idx === 0;
                  const rowNum = String(tr.n).padStart(2, "0");

                  return (
                    <div
                      key={`${release.code}-${release.id}-track-${idx}`}
                      ref={(el) => {
                        trackRowRefs.current[idx] = el;
                        if (detailDomRefs) {
                          detailDomRefs.current.trackRows[idx] = el;
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      data-interactive="true"
                      onMouseEnter={() => setHoveredTrackIdx(idx)}
                      onMouseLeave={() => setHoveredTrackIdx(null)}
                      onClick={() => handleTrackRowClick(idx)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleTrackRowClick(idx);
                        }
                      }}
                      style={{
                        position: "relative",
                        height: "46px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "0 8px",
                        borderBottom: "1px solid var(--hairline)",
                        backgroundColor: isRowHovered
                          ? "rgba(17, 17, 17, 0.04)"
                          : "transparent",
                        cursor: "pointer",
                        opacity: 0,
                        transform: "translate3d(0, 12px, 0)",
                        transition: "background-color 0.2s ease",
                      }}
                    >
                      {isCurrentRow && (
                        <span
                          ref={activeBarRef}
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            left: 0,
                            top: "6px",
                            bottom: "6px",
                            width: "2px",
                            backgroundColor: detailTokens.detailBtn,
                            transformOrigin: "top center",
                            transform: "scaleY(0)",
                          }}
                        />
                      )}

                      <span
                        className="mono-label"
                        style={{
                          width: "36px",
                          flexShrink: 0,
                          color:
                            isRowHovered || (isCurrentRow && isPlaying)
                              ? detailTokens.detailBtn
                              : "var(--muted)",
                        }}
                      >
                        {isRowHovered
                          ? isCurrentRow && isPlaying
                            ? "❚❚"
                            : "▶"
                          : isCurrentRow && isPlaying
                          ? "❚❚"
                          : rowNum}
                      </span>

                      <span
                        style={{
                          flex: 1,
                          fontSize: "14.5px",
                          fontWeight: isCurrentRow ? 500 : 400,
                          color: "var(--ink)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          paddingRight: "16px",
                        }}
                      >
                        {tr.title}
                      </span>

                      <span
                        className="mono-label"
                        style={{
                          color: "var(--muted)",
                          flexShrink: 0,
                        }}
                      >
                        {formatDuration(tr.durationSec)}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* 7. Bottom Action Row: [Play Pill + caption below] beside the docked player slot (player is root-mounted and tracks this slot) */}
              <div
                className="detail-bottom-action-row"
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "24px",
                  marginBottom: "88px",
                }}
              >
                <div
                  className="detail-action-col"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: "14px",
                    width: "368px",
                    flexShrink: 0,
                  }}
                >
                <button
                  ref={(el) => {
                    if (detailDomRefs) detailDomRefs.current.playPill = el;
                  }}
                  type="button"
                  onClick={onTogglePlay}
                  data-interactive="true"
                  style={{
                    background: "var(--ink)",
                    color: "#FFFFFF",
                    fontFamily: "var(--font-ui)",
                    fontWeight: 500,
                    fontSize: "11px",
                    letterSpacing: "0.14em",
                    fontVariantNumeric: "tabular-nums",
                    textTransform: "uppercase",
                    padding: "14px 24px",
                    borderRadius: "999px",
                    border: "none",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "10px",
                    boxShadow: "0 10px 24px rgba(0, 0, 0, 0.14)",
                    flexShrink: 0,
                    opacity: 0,
                    transform: "translate3d(0, 12px, 0)",
                  }}
                >
                  <span>{isPlaying ? "❚❚" : "▶"}</span>
                  <span>{isPlaying ? "PAUSE" : "PLAY PREVIEW"}</span>
                </button>

                <p
                  className="caption-italic"
                  style={{
                    fontSize: "17px",
                    lineHeight: 1.35,
                    maxWidth: "368px",
                    margin: 0,
                    color: "rgba(17, 17, 17, 0.72)",
                    whiteSpace: "pre-line",
                    opacity: 1,
                  }}
                >
                  {captionText}
                </p>

                {release.embeddable === false && (
                  <a
                    ref={(el) => {
                      if (detailDomRefs) detailDomRefs.current.footnote = el;
                    }}
                    href={`https://music.youtube.com/watch?v=${release.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mono-tiny"
                    style={{
                      padding: "12px 18px",
                      borderRadius: "999px",
                      border: "1px solid rgba(17, 17, 17, 0.2)",
                      color: "var(--ink)",
                      textDecoration: "none",
                      opacity: 0,
                      transform: "translate3d(0, 12px, 0)",
                    }}
                  >
                    Open in YouTube Music ↗
                  </a>
                )}
                </div>

                {/* Docked player slot: sits beside the Play Preview pill cleanly clear of tracklist (368px) and 3D cover stage */}
                <div
                  ref={(el) => {
                    if (detailDomRefs) detailDomRefs.current.playerSlot = el;
                  }}
                  className="detail-player-slot"
                  aria-hidden="true"
                  style={{
                    width: "218px",
                    height: "240px",
                    marginTop: "-116px",
                    flexShrink: 0,
                    pointerEvents: "none",
                  }}
                />
              </div>
            </div>

            {/* Right Area: Larger 3D Floating Cover (1.95–2.55) + Specular Grooved Vinyl (2.85–3.90) */}
              <div
                className="detail-right-stage"
                style={{
                  width: "54%",
                  height: "calc(100vh - 96px)",
                  position: "sticky",
                  top: "76px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-start",
                  paddingLeft: "24px",
                  zIndex: 18,
                  pointerEvents: "none",
                  opacity: hideStageDuringFlight ? 0 : 1,
                }}
              >
              <div
                ref={(el) => {
                  (floatRigRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
                  if (detailDomRefs) detailDomRefs.current.coverRig = el;
                }}
                style={{
                  position: "relative",
                  width: "clamp(330px, 34.5vw, 480px)",
                  height: "clamp(330px, 34.5vw, 480px)",
                  perspective: "1400px",
                  opacity: 0,
                  pointerEvents: "auto",
                }}
              >
                {/* Soft contact shadow under the cover (2.20–2.60: fades in) */}
                <div
                  ref={(el) => {
                    if (detailDomRefs) detailDomRefs.current.coverShadow = el;
                  }}
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    left: "-4%",
                    right: "-4%",
                    bottom: "-26px",
                    height: "44px",
                    borderRadius: "50%",
                    background:
                      "radial-gradient(ellipse at center, rgba(17, 17, 17, 0.32) 0%, rgba(17, 17, 17, 0.12) 48%, rgba(17, 17, 17, 0) 76%)",
                    filter: "blur(8px)",
                    opacity: 0,
                    pointerEvents: "none",
                  }}
                />

                <div
                  ref={(el) => {
                    (tiltRigRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
                    if (detailDomRefs) detailDomRefs.current.coverBox = el;
                  }}
                  style={{
                    width: "100%",
                    height: "100%",
                    position: "relative",
                    transformStyle: "preserve-3d",
                    transform:
                      "translate3d(4vw, 35vh, 0) scale(0.85) rotateY(-80deg) rotateX(3deg)",
                    willChange: "transform",
                  }}
                >
                  <div
                    ref={(el) => {
                      (vinylOffsetRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
                      if (detailDomRefs) detailDomRefs.current.vinylOffset = el;
                    }}
                    style={{
                      position: "absolute",
                      top: "2%",
                      left: "2%",
                      width: "96%",
                      height: "96%",
                      transform: "translateZ(-10px)",
                      opacity: 0,
                      pointerEvents: "none",
                    }}
                  >
                    <div
                      ref={(el) => {
                        (vinylDiscRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
                        if (detailVinylTargetRef) {
                          (detailVinylTargetRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
                        }
                        if (detailDomRefs) detailDomRefs.current.vinylDisc = el;
                      }}
                      style={{
                        width: "100%",
                        height: "100%",
                        borderRadius: "50%",
                        overflow: "hidden",
                        backgroundColor: "#141112",
                        boxShadow: "0 24px 52px rgba(12, 10, 12, 0.34)",
                        willChange: "transform",
                      }}
                    >
                      <canvas
                        ref={vinylCanvasRef}
                        style={{
                          width: "100%",
                          height: "100%",
                          display: "block",
                          transform: "scale(1.032)",
                        }}
                      />
                    </div>
                  </div>

                  {/* Left 3D spine thickness */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "20px",
                      height: "100%",
                      background: release.spineColor,
                      transformOrigin: "left center",
                      transform: "rotateY(-90deg)",
                      filter: "brightness(0.76)",
                    }}
                  />

                  {/* Right 3D spine/sleeve thickness (visible when cover is at rotateY -80deg..0deg) */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      right: 0,
                      width: "22px",
                      height: "100%",
                      background: release.spineColor,
                      transformOrigin: "right center",
                      transform: "rotateY(90deg)",
                      filter: "brightness(0.72)",
                    }}
                  />

                  <div
                    ref={detailCoverTargetRef}
                    onClick={onTogglePlay}
                    data-interactive="true"
                    style={{
                      width: "100%",
                      height: "100%",
                      position: "relative",
                      transform: "translateZ(6px)",
                      boxShadow:
                        "-18px 22px 44px rgba(17, 17, 17, 0.18), 0 4px 14px rgba(17, 17, 17, 0.1)",
                      cursor: "pointer",
                      backgroundColor: release.spineColor,
                    }}
                  >
                    <canvas
                      ref={coverCanvasRef}
                      style={{
                        width: "100%",
                        height: "100%",
                        display: "block",
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Section G: "NEXT ON THE SHELF →" Bottom Riser Strip (p > 0.85) */}
          {nextRelease && (
            <div
              ref={nextStripRef}
              role="button"
              tabIndex={0}
              data-interactive="true"
              onClick={() => {
                if (onNextOnShelf) {
                  onNextOnShelf(nextIndex);
                } else {
                  onSelectIndexWithCrossfade(nextIndex);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onNextOnShelf?.(nextIndex);
                }
              }}
              style={{
                position: "fixed",
                left: "24px",
                right: "24px",
                bottom: "20px",
                zIndex: 35,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "18px",
                padding: "12px 18px",
                borderRadius: "14px",
                background: "rgba(255, 255, 255, 0.72)",
                border: "1px solid rgba(17, 17, 17, 0.1)",
                boxShadow: "0 16px 38px rgba(17, 17, 17, 0.12)",
                cursor: "pointer",
                opacity: showNextStrip ? 1 : 0,
                pointerEvents: showNextStrip ? "auto" : "none",
                transform: showNextStrip
                  ? "translate3d(0, 0, 0)"
                  : "translate3d(0, 120%, 0)",
                transition:
                  "transform 0.5s var(--ease-move), opacity 0.4s var(--ease-move)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "16px", minWidth: 0 }}>
                <img
                  src={nextCoverSrc}
                  alt={nextRelease.title}
                  style={{
                    width: "64px",
                    height: "64px",
                    borderRadius: "6px",
                    objectFit: "cover",
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <div className="mono-tiny" style={{ color: "var(--muted)", marginBottom: "4px" }}>
                    {isRankMode ? "NEXT IN THE RANKING" : "NEXT ON THE SHELF"} · {nextRelease.code}
                  </div>
                  <div
                    style={{
                      fontSize: "17px",
                      fontWeight: 600,
                      letterSpacing: "-0.02em",
                      color: "var(--ink)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {nextRelease.title} — {nextRelease.artist}
                  </div>
                </div>
              </div>
              <span className="mono-label" style={{ color: detailTokens.detailBtn, flexShrink: 0 }}>
                OPEN RECORD →
              </span>
            </div>
          )}
        </div>
      </div>

      <style>{`
        .detail-scroll-root {
          scrollbar-width: none;
        }
        .detail-scroll-root::-webkit-scrollbar {
          display: none;
        }
        .detail-back-pill:hover {
          background-color: var(--ink) !important;
          color: #FFFFFF !important;
          border-color: var(--ink) !important;
        }

        @media (max-width: 1180px) and (min-width: 901px) {
          .detail-left-col {
            margin-left: 42px !important;
          }
          .detail-huge-title {
            font-size: clamp(44px, 5.2vw, 72px) !important;
          }
        }

        @media (max-width: 900px) {
          .detail-topbar {
            padding: 16px 16px 14px !important;
            gap: 10px !important;
          }
          .detail-back-pill {
            padding: 8px 12px !important;
            font-size: 9.5px !important;
            letter-spacing: 0.1em !important;
            white-space: nowrap !important;
            flex-shrink: 0 !important;
          }
          .detail-topbar-meta {
            gap: 8px !important;
            font-size: 9.5px !important;
            letter-spacing: 0.1em !important;
            white-space: nowrap !important;
            flex-shrink: 0 !important;
          }
          .detail-topbar-divider {
            width: 14px !important;
          }
          .detail-main-grid {
            flex-direction: column-reverse !important;
            align-items: center !important;
          }
          .detail-right-stage {
            position: relative !important;
            top: 0 !important;
            width: 100% !important;
            height: auto !important;
            padding: 16px 20px 36px !important;
            justify-content: flex-start !important;
          }
          .detail-right-stage > div {
            width: min(62vw, 240px) !important;
            height: min(62vw, 240px) !important;
          }
          .detail-left-col {
            width: 100% !important;
            margin-left: 0 !important;
            padding: 8px 20px 110px !important;
          }
          .detail-bottom-action-row {
            flex-direction: column !important;
          }
          .detail-action-col {
            width: 100% !important;
            max-width: 368px !important;
          }
          .detail-player-slot {
            margin-top: 12px !important;
          }
          .detail-huge-title {
            width: 100% !important;
            max-width: 100% !important;
            font-size: clamp(30px, 8.8vw, 52px) !important;
            display: block !important;
            overflow: visible !important;
          }
          .detail-title-line {
            white-space: normal !important;
            text-overflow: clip !important;
            overflow-wrap: break-word !important;
          }
          .detail-ghost-number {
            font-size: 160px !important;
            right: -0.06em !important;
            bottom: -18px !important;
          }
        }
        @media (max-width: 430px) {
          .detail-topbar-divider {
            display: none !important;
          }
          .detail-topbar-meta {
            gap: 6px !important;
          }
        }
      `}</style>
    </div>
  );
}
