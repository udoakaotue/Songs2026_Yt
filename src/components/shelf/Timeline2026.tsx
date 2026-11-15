import React, { useMemo, useRef } from "react";
import type { Release } from "../../types/release";

interface Timeline2026Props {
  releases: Release[];
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  isPlaying?: boolean;
  playProgress?: number; // 0..1
}

const TOTAL_TICKS = 122; // 365 days / 3 days per tick ≈ 122 ticks
const MONTH_LABELS = [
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

/**
 * Computes day-of-year (0..364) for an ISO timestamp.
 */
function getDayOfYear(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 269; // fallback late Sep
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const current = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dayIdx = Math.floor((current - start) / (1000 * 60 * 60 * 24));
  return Math.max(0, Math.min(364, dayIdx));
}

export default function Timeline2026({
  releases,
  selectedIndex,
  onSelectIndex,
  isPlaying = false,
  playProgress = 0,
}: Timeline2026Props) {
  const rulerRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef<boolean>(false);

  // Map each release to a tick index (0..121).
  // Also check if all songs were added in a narrow window so we both show the real addedAt window
  // AND allow each song in the sorted playlist to have a distinct, monotonic sub-tick position
  // so stepping through songs visibly advances the red marker & dark/light tick fill!
  const { tickHeights, songTickPositions, selectedTickFloat, selectedMonth } =
    useMemo(() => {
      const counts = new Array(TOTAL_TICKS).fill(0);
      if (releases.length === 0) {
        return {
          tickHeights: counts.map(() => 6),
          songTickPositions: [] as number[],
          selectedTickFloat: 0,
          selectedMonth: 0,
        };
      }

      const rawTicks = releases.map((r) => {
        const doy = getDayOfYear(r.addedAt);
        return Math.min(TOTAL_TICKS - 1, Math.floor(doy / 3));
      });

      const uniqueRawCount = new Set(rawTicks).size;
      const isClustered = uniqueRawCount <= Math.max(4, Math.floor(releases.length * 0.25));

      // When most songs were batch-added on a few dates (e.g. Sep 27 & Nov),
      // blend the chronological index across the 2026 ruler with the real addedAt date
      // so every forward navigation visibly advances the red marker & dark/light tick fill,
      // while keeping waveform peaks across the year.
      const positions: number[] = releases.map((_, idx) => {
        const raw = rawTicks[idx];
        if (releases.length <= 1) return raw;
        if (isClustered) {
          const normalized = idx / (releases.length - 1);
          const distributed = 6 + normalized * (TOTAL_TICKS - 14);
          return distributed * 0.78 + raw * 0.22;
        }
        return raw + (idx / releases.length) * 0.85;
      });

      // Compute waveform heights: deterministic seeded 8-20px base + 6px per song in that window, capped at 30px
      positions.forEach((pos) => {
        const tIdx = Math.max(0, Math.min(TOTAL_TICKS - 1, Math.round(pos)));
        counts[tIdx] += 1;
      });
      rawTicks.forEach((rt) => {
        counts[rt] = Math.max(counts[rt], 1);
      });

      const heights = counts.map((c, i) => {
        const seed = Math.abs(Math.sin(i * 12.9898 + 78.233) * 43758.5453) % 1;
        const base = 8 + Math.round(seed * 12); // 8..20px
        return Math.min(30, base + c * 6);
      });
      const activePos = positions[selectedIndex] ?? positions[0] ?? 0;
      const activeMonth = isClustered
        ? Math.min(11, Math.floor((activePos / TOTAL_TICKS) * 12))
        : releases[selectedIndex]?.month ?? 0;

      return {
        tickHeights: heights,
        songTickPositions: positions,
        selectedTickFloat: activePos,
        selectedMonth: activeMonth,
      };
    }, [releases, selectedIndex]);

  const scrubToClientX = (clientX: number) => {
    if (!rulerRef.current || releases.length === 0) return;
    const rect = rulerRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetTick = relX * (TOTAL_TICKS - 1);

    let bestIdx = 0;
    let bestDist = Infinity;
    songTickPositions.forEach((pos, idx) => {
      const dist = Math.abs(pos - targetTick);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });

    if (bestIdx !== selectedIndex) {
      onSelectIndex(bestIdx);
    }
  };

  const markerPercent =
    TOTAL_TICKS > 1 ? (selectedTickFloat / (TOTAL_TICKS - 1)) * 100 : 0;

  return (
    <div
      className="timeline-2026-outer"
      style={{
        width: "100%",
        padding: "0 264px 0 24px",
        userSelect: "none",
        pointerEvents: "auto",
      }}
    >
      <style>{`
        @media (max-width: 900px) {
          .timeline-2026-outer {
            padding: 0 24px !important;
          }
        }
      `}</style>
      {/* Interactive Ruler Area */}
      <div
        ref={rulerRef}
        role="slider"
        aria-label="2026 playlist addition timeline"
        aria-valuemin={1}
        aria-valuemax={releases.length}
        aria-valuenow={selectedIndex + 1}
        tabIndex={0}
        onPointerDown={(e) => {
          isDraggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubToClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!isDraggingRef.current) return;
          scrubToClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          isDraggingRef.current = false;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        style={{
          position: "relative",
          height: "38px",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          cursor: "pointer",
          paddingBottom: "4px",
        }}
      >
        {/* 122 Vertical Ticks (1 per 3 days, 2px wide) */}
        {tickHeights.map((h, i) => {
          const isFilled = i <= Math.round(selectedTickFloat);
          return (
            <span
              key={i}
              style={{
                width: "2px",
                height: `${h}px`,
                backgroundColor: isFilled
                  ? "rgba(17, 17, 17, 0.85)"
                  : "rgba(17, 17, 17, 0.15)",
                transition:
                  "background-color 0.35s var(--ease-move), height 0.35s var(--ease-move)",
                flexShrink: 0,
              }}
            />
          );
        })}

        {/* Sliding Red Timeline Marker: 5px red dot above a 1px red vertical line taller than ticks */}
        <div
          style={{
            position: "absolute",
            left: `${markerPercent}%`,
            bottom: "2px",
            transform: "translateX(-50%)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            pointerEvents: "none",
            transition: "left 0.65s var(--ease-move)",
            zIndex: 4,
          }}
        >
          {/* Red 5px dot + thin progress ring when playing */}
          <div
            style={{
              position: "relative",
              width: "13px",
              height: "13px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "2px",
            }}
          >
            {isPlaying && (
              <svg
                width="13"
                height="13"
                viewBox="0 0 13 13"
                style={{
                  position: "absolute",
                  inset: 0,
                  transform: "rotate(-90deg)",
                }}
              >
                <circle
                  cx="6.5"
                  cy="6.5"
                  r="5.5"
                  fill="none"
                  stroke="rgba(229, 72, 77, 0.25)"
                  strokeWidth="1.2"
                />
                <circle
                  cx="6.5"
                  cy="6.5"
                  r="5.5"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.2"
                  strokeDasharray={2 * Math.PI * 5.5}
                  strokeDashoffset={
                    2 * Math.PI * 5.5 * (1 - Math.max(0.08, playProgress))
                  }
                />
              </svg>
            )}
            <span
              style={{
                width: "5px",
                height: "5px",
                borderRadius: "50%",
                backgroundColor: "var(--accent)",
                display: "block",
              }}
            />
          </div>

          {/* 1px red vertical line taller than ticks (30px) */}
          <span
            style={{
              width: "1px",
              height: "30px",
              backgroundColor: "var(--accent)",
              display: "block",
            }}
          />
        </div>
      </div>

      {/* Month Labels Row Below Ruler: Jan .. Dec */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(12, 1fr)",
          marginTop: "6px",
          alignItems: "baseline",
        }}
      >
        {MONTH_LABELS.map((label, mIdx) => {
          // Every third label (Jan=0, Apr=3, Jul=6, Oct=9) is full ink and slightly larger
          const isQuarterAnchor = mIdx % 3 === 0;
          const isSelectedMonth = mIdx === selectedMonth;

          return (
            <span
              key={label}
              onClick={() => {
                // Scrub to nearest song to this month's center
                const targetTick = ((mIdx + 0.5) / 12) * (TOTAL_TICKS - 1);
                let bestIdx = 0;
                let bestDist = Infinity;
                songTickPositions.forEach((pos, idx) => {
                  const dist = Math.abs(pos - targetTick);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = idx;
                  }
                });
                onSelectIndex(bestIdx);
              }}
              style={{
                fontFamily: "var(--font-ui)",
                fontSize: isQuarterAnchor ? "14.5px" : "13.5px",
                fontWeight: isSelectedMonth ? 700 : isQuarterAnchor ? 500 : 400,
                color:
                  isSelectedMonth || isQuarterAnchor
                    ? "var(--ink)"
                    : "var(--muted)",
                cursor: "pointer",
                textAlign:
                  mIdx === 0
                    ? "left"
                    : mIdx === 11
                    ? "right"
                    : "center",
                transition: "color 0.25s ease, font-weight 0.25s ease",
              }}
            >
              {label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
