import React, { useCallback, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { config } from "../../config";
import type { Release } from "../../types/release";

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface DockedMiniPlayerProps {
  release: Release | undefined;
  isPlaying: boolean;
  radioMode: boolean;
  onPlayStateChange: (playing: boolean) => void;
  onEnded: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleRadio: () => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onMarkUnavailable?: (videoId: string) => void;
  seekToRef?: React.MutableRefObject<((ratio: number) => void) | null>;
  isDetailOpen?: boolean;
  isTransitioning?: boolean;
  detailBg?: string;
  getDetailSlotEl?: () => HTMLDivElement | null;
}

const FRAME_WIDTH = 218; // 200px viewport + 8px padding * 2 + 1px border * 2
const SHELF_OFF_X = 280; // Slides cleanly past the right edge of the viewport
const DETAIL_MIN_OFF_Y = 420; // Slides cleanly past the bottom edge of the viewport

export default function DockedMiniPlayer({
  release,
  isPlaying,
  radioMode: _radioMode,
  onPlayStateChange,
  onEnded,
  onPrev,
  onNext,
  onToggleRadio: _onToggleRadio,
  onProgress,
  onMarkUnavailable,
  seekToRef,
  isDetailOpen = false,
  isTransitioning = false,
  detailBg,
  getDetailSlotEl,
}: DockedMiniPlayerProps) {
  const asideRef = useRef<HTMLElement>(null);
  const playerHostRef = useRef<HTMLDivElement>(null);
  const ytPlayerRef = useRef<any>(null);
  const readyRef = useRef<boolean>(false);
  const currentVideoIdRef = useRef<string>("");

  const isPlayingPropRef = useRef<boolean>(isPlaying);
  isPlayingPropRef.current = isPlaying;
  const isDetailOpenRef = useRef<boolean>(isDetailOpen);
  isDetailOpenRef.current = isDetailOpen;
  const prevDetailRef = useRef<boolean>(isDetailOpen);
  const prevTransitioningRef = useRef<boolean>(isTransitioning);

  // Imperative slide-in / slide-out offset (never display:none, visibility:hidden, or opacity:0)
  const animOffsetRef = useRef<{ x: number; y: number }>({ x: SHELF_OFF_X, y: 0 });
  const isShownRef = useRef<boolean>(false);
  const hideTimerRef = useRef<number | null>(null);
  const lastSlotRectRef = useRef<{ left: number; top: number }>({ left: 464, top: 595 });

  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const onPrevRef = useRef(onPrev);
  onPrevRef.current = onPrev;
  const onNextRef = useRef(onNext);
  onNextRef.current = onNext;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onMarkUnavailableRef = useRef(onMarkUnavailable);
  onMarkUnavailableRef.current = onMarkUnavailable;
  const getDetailSlotElRef = useRef(getDetailSlotEl);
  getDetailSlotElRef.current = getDetailSlotEl;

  const [apiReady, setApiReady] = useState<boolean>(false);
  const [duration, setDuration] = useState<number>(0);

  const syncSlotRect = useCallback(() => {
    const slotEl = getDetailSlotElRef.current?.();
    if (slotEl) {
      const rect = slotEl.getBoundingClientRect();
      if (rect.width > 0 || rect.top !== 0 || rect.left !== 0) {
        lastSlotRectRef.current = { left: rect.left, top: rect.top };
      }
    }
    return lastSlotRectRef.current;
  }, []);

  const getOffEdgeVector = useCallback(
    (detailMode: boolean) => {
      if (!detailMode) {
        return { x: SHELF_OFF_X, y: 0 };
      }
      const { top: slotTop } = syncSlotRect();
      const vh = typeof window !== "undefined" ? window.innerHeight : 900;
      return { x: 0, y: Math.max(DETAIL_MIN_OFF_Y, vh - slotTop + 60) };
    },
    [syncSlotRect]
  );

  const applyAsidePosition = useCallback(() => {
    const el = asideRef.current;
    if (!el) return;
    if (isDetailOpenRef.current) {
      const rect = syncSlotRect();
      el.style.right = "auto";
      el.style.bottom = "auto";
      el.style.left = `${rect.left.toFixed(1)}px`;
      el.style.top = `${rect.top.toFixed(1)}px`;
    } else {
      el.style.left = "auto";
      el.style.top = "auto";
      el.style.right = "24px";
      el.style.bottom = "46px";
    }
    el.style.transform = `translate3d(${animOffsetRef.current.x.toFixed(
      2
    )}px, ${animOffsetRef.current.y.toFixed(2)}px, 0px)`;
    el.style.pointerEvents = isShownRef.current ? "auto" : "none";
  }, [syncSlotRect]);

  // Seek hook used by the header progress slider
  useEffect(() => {
    if (!seekToRef) return;
    seekToRef.current = (ratio: number) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      const effDur =
        ytPlayerRef.current?.getDuration?.() ||
        duration ||
        release?.durationSec ||
        200;
      const targetSec = clamped * effDur;
      onProgressRef.current?.(targetSec, effDur);
      try {
        ytPlayerRef.current?.seekTo?.(targetSec, true);
      } catch {
        // ignore
      }
    };
    return () => {
      seekToRef.current = null;
    };
  }, [seekToRef, duration, release]);

  // 1. Load official YouTube IFrame Player API script once
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.YT && window.YT.Player) {
      setApiReady(true);
      return;
    }

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prevCallback) prevCallback();
      setApiReady(true);
    };

    if (!existingScript) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.async = true;
      document.head.appendChild(tag);
    }
  }, []);

  // 2. Instantiate YT.Player inside the visible >= 200x200px viewport
  useEffect(() => {
    if (!apiReady || !playerHostRef.current || ytPlayerRef.current) return;
    if (!release) return;

    currentVideoIdRef.current = release.id;

    try {
      ytPlayerRef.current = new window.YT.Player(playerHostRef.current, {
        width: "200",
        height: "200",
        videoId: release.id,
        playerVars: {
          autoplay: isPlayingPropRef.current ? 1 : 0,
          controls: 1,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (ev: any) => {
            readyRef.current = true;
            const dur = ev.target?.getDuration?.() || release.durationSec || 0;
            if (dur > 0) {
              setDuration(dur);
              onProgressRef.current?.(0, dur);
            }
            if (isPlayingPropRef.current && release.embeddable !== false) {
              try {
                ev.target.playVideo();
              } catch {
                // ignore autoplay policy block until user gesture
              }
            }
          },
          onStateChange: (ev: any) => {
            const YTState = window.YT?.PlayerState;
            if (!YTState) return;
            if (ev.data === YTState.PLAYING) {
              onPlayStateChangeRef.current(true);
              const dur = ev.target?.getDuration?.() || 0;
              if (dur > 0) setDuration(dur);
            } else if (ev.data === YTState.PAUSED) {
              onPlayStateChangeRef.current(false);
            } else if (ev.data === YTState.ENDED) {
              onEndedRef.current();
            }
          },
          onError: (ev: any) => {
            if (
              ev.data === 100 ||
              ev.data === 101 ||
              ev.data === 150 ||
              ev.data === 2 ||
              ev.data === 5
            ) {
              if (currentVideoIdRef.current) {
                onMarkUnavailableRef.current?.(currentVideoIdRef.current);
              }
              onNextRef.current();
            }
          },
        },
      });
    } catch (err) {
      console.warn("[IwasHere] Failed to initialize YT.Player:", err);
    }
  }, [apiReady, release]);

  // 3. Cue or load new videoId when selected release changes
  useEffect(() => {
    if (!release) return;
    const effDur = release.durationSec || 0;
    setDuration(effDur);
    onProgressRef.current?.(0, effDur);

    if (isPlaying && release.embeddable === false) {
      onMarkUnavailableRef.current?.(release.id);
      const t = setTimeout(() => onNextRef.current(), 120);
      return () => clearTimeout(t);
    }

    const player = ytPlayerRef.current;
    if (!player || !readyRef.current) return;

    if (currentVideoIdRef.current !== release.id) {
      currentVideoIdRef.current = release.id;
      try {
        if (isPlaying && release.embeddable !== false) {
          player.loadVideoById(release.id);
        } else {
          player.cueVideoById(release.id);
        }
      } catch {
        // ignore
      }
    }
  }, [release, isPlaying]);

  // 4. Sync play / pause state with YT.Player
  useEffect(() => {
    const player = ytPlayerRef.current;
    if (!player || !readyRef.current || !release) return;
    if (release.embeddable === false) return;

    try {
      const state = player.getPlayerState?.();
      const YTState = window.YT?.PlayerState;
      if (isPlaying && state !== YTState?.PLAYING && state !== YTState?.BUFFERING) {
        player.playVideo?.();
      } else if (!isPlaying && state === YTState?.PLAYING) {
        player.pauseVideo?.();
      }
    } catch {
      // ignore
    }
  }, [isPlaying, release]);

  // 5. Poll current playback time while playing
  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => {
      const player = ytPlayerRef.current;
      if (player && readyRef.current && typeof player.getCurrentTime === "function") {
        const t = player.getCurrentTime() || 0;
        const d = player.getDuration?.() || release?.durationSec || 0;
        if (d > 0) setDuration(d);
        onProgressRef.current?.(t, d);
      }
    }, 250);
    return () => clearInterval(id);
  }, [isPlaying, release]);

  // 6. Wire navigator.mediaSession metadata and hardware media key handlers
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !release) {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: release.title,
        artist: release.artist,
        album: `${config.brand} — ${config.tagline}`,
        artwork: [
          {
            src: release.coverUrl,
            sizes: "512x512",
            type: "image/jpeg",
          },
        ],
      });

      navigator.mediaSession.setActionHandler("play", () => onPlayStateChangeRef.current(true));
      navigator.mediaSession.setActionHandler("pause", () => onPlayStateChangeRef.current(false));
      navigator.mediaSession.setActionHandler("stop", () => onPlayStateChangeRef.current(false));
      navigator.mediaSession.setActionHandler("previoustrack", () => onPrevRef.current());
      navigator.mediaSession.setActionHandler("nexttrack", () => onNextRef.current());
    } catch {
      // ignore unsupported mediaSession actions
    }
  }, [release]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    } catch {
      // ignore
    }
  }, [isPlaying]);

  // 7. Slide-in / 3s delayed slide-out with GSAP (0.5s expo.out) + mode switching (shelf <-> detail)
  useEffect(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    const modeChanged = prevDetailRef.current !== isDetailOpen;
    const transitionStarted = !prevTransitioningRef.current && isTransitioning;
    prevDetailRef.current = isDetailOpen;
    prevTransitioningRef.current = isTransitioning;

    const shouldShow = isPlaying && !isTransitioning;

    if (shouldShow) {
      if (modeChanged) {
        // Anchor directly from the new mode's off-edge vector before sliding in
        const startOff = getOffEdgeVector(isDetailOpen);
        animOffsetRef.current.x = startOff.x;
        animOffsetRef.current.y = startOff.y;
        applyAsidePosition();
      }
      isShownRef.current = true;
      gsap.killTweensOf(animOffsetRef.current);
      gsap.to(animOffsetRef.current, {
        x: 0,
        y: 0,
        duration: 0.5,
        ease: "expo.out",
        onUpdate: applyAsidePosition,
        onComplete: applyAsidePosition,
      });
    } else if (isTransitioning) {
      isShownRef.current = false;
      gsap.killTweensOf(animOffsetRef.current);
      const off = getOffEdgeVector(isDetailOpen);
      if (transitionStarted) {
        gsap.to(animOffsetRef.current, {
          x: off.x,
          y: off.y,
          duration: 0.28,
          ease: "power2.out",
          onUpdate: applyAsidePosition,
        });
      } else {
        animOffsetRef.current.x = off.x;
        animOffsetRef.current.y = off.y;
        applyAsidePosition();
      }
    } else {
      // Paused or stopped (!isPlaying && !isTransitioning)
      if (modeChanged || !isShownRef.current) {
        isShownRef.current = false;
        gsap.killTweensOf(animOffsetRef.current);
        const off = getOffEdgeVector(isDetailOpen);
        animOffsetRef.current.x = off.x;
        animOffsetRef.current.y = off.y;
        applyAsidePosition();
      } else {
        // Keep visible for 3s after pause/stop, then slide out over 0.5s with expo.out
        hideTimerRef.current = window.setTimeout(() => {
          hideTimerRef.current = null;
          isShownRef.current = false;
          const off = getOffEdgeVector(isDetailOpenRef.current);
          gsap.killTweensOf(animOffsetRef.current);
          gsap.to(animOffsetRef.current, {
            x: off.x,
            y: off.y,
            duration: 0.5,
            ease: "expo.out",
            onUpdate: applyAsidePosition,
            onComplete: applyAsidePosition,
          });
        }, 3000);
      }
    }

    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [isPlaying, isDetailOpen, isTransitioning, applyAsidePosition, getOffEdgeVector]);

  // Keep detail-mode coordinates locked to the detail page Play Preview slot on scroll/resize
  useEffect(() => {
    applyAsidePosition();
    if (!isDetailOpen) return;

    let rafId = 0;
    const syncLoop = () => {
      applyAsidePosition();
      rafId = requestAnimationFrame(syncLoop);
    };
    rafId = requestAnimationFrame(syncLoop);

    window.addEventListener("resize", applyAsidePosition);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", applyAsidePosition);
    };
  }, [isDetailOpen, applyAsidePosition]);

  if (!release) return null;

  // Off-screen fallback only if explicitly re-enabled via config.hidePlayer
  if (config.hidePlayer) {
    return (
      <div
        aria-hidden="true"
        style={{
          position: "fixed",
          left: "-10000px",
          top: 0,
          width: "200px",
          height: "200px",
          opacity: 0,
          pointerEvents: "none",
        }}
      >
        <div ref={playerHostRef} style={{ width: "200px", height: "200px" }} />
      </div>
    );
  }

  const frameBg =
    isDetailOpen && detailBg ? detailBg : "var(--bg-shelf-top)";

  return (
    <aside
      ref={asideRef}
      aria-label="YouTube Music Player"
      className="docked-mini-player"
      style={{
        position: "fixed",
        zIndex: 65,
        width: `${FRAME_WIDTH}px`,
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        willChange: "transform",
      }}
    >
      {/* Small mono label above frame with current code and title, matching the header */}
      <div
        className="docked-player-label"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          marginBottom: "6px",
          minWidth: 0,
          width: "100%",
        }}
      >
        <span
          className={isPlaying ? "platter-live-dot-playing" : ""}
          style={{
            width: "5px",
            height: "5px",
            borderRadius: "50%",
            backgroundColor: "var(--accent)",
            flexShrink: 0,
            display: "inline-block",
          }}
        />
        <span
          className="mono-label"
          style={{
            color: "var(--ink)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            fontSize: "10.5px",
            letterSpacing: "0.14em",
            minWidth: 0,
          }}
        >
          {`${release.code} ${release.title.toUpperCase()}`}
        </span>
      </div>

      {/* Token-styled frame: 12px radius, 1px hairline border, page/cover-tint background, 8px padding */}
      <div
        className="docked-player-frame"
        style={{
          width: `${FRAME_WIDTH}px`,
          height: `${FRAME_WIDTH}px`,
          padding: "8px",
          borderRadius: "12px",
          border: "1px solid var(--hairline-strong)",
          background: frameBg,
          boxShadow: "0 14px 34px rgba(17, 17, 17, 0.12)",
          boxSizing: "border-box",
          transition: "background 0.35s var(--ease-move)",
        }}
      >
        <div
          className="docked-player-viewport"
          style={{
            width: "200px",
            height: "200px",
            borderRadius: "6px",
            overflow: "hidden",
            backgroundColor: "#0A0A0C",
            position: "relative",
          }}
        >
          <div
            ref={playerHostRef}
            style={{
              width: "200px",
              height: "200px",
            }}
          />
        </div>
      </div>

      <style>{`
        .docked-mini-player {
          right: 24px;
          bottom: 46px;
          transform: translate3d(${SHELF_OFF_X}px, 0px, 0px);
          pointer-events: none;
        }
        .docked-mini-player iframe {
          width: 200px !important;
          height: 200px !important;
          display: block !important;
          border: 0 !important;
        }
      `}</style>
    </aside>
  );
}
