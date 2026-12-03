import React, { useMemo, useRef } from "react";
import { config } from "../../config";
import type { Release } from "../../types/release";

interface Timeline2026Props {
  releases: Release[];
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  isPlaying?: boolean;
  playProgress?: number; // 0..1
}

const TOTAL_CALENDAR_TICKS = 122; // 365 days / 3 days per tick ≈ 122 ticks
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

/**
 * Computes ~11-12 evenly spaced rank labels from 1..N, always including 1 and N.
 * Example for N=100: [1, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].
 */
function computeRankLabels(total: number): number[] {
  if (total <= 0) return [];
  if (total === 1) return [1];
  if (total <= 12) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  const candidates = [2, 3, 5, 10, 15, 20, 25, 30, 40, 50];
  let bestStep = 10;
  let bestDiff = Infinity;
  for (const step of candidates) {
    const diff = Math.abs(total / step - 10.5);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestStep = step;
    }
  }

  const labels: number[] = [1];
  for (let r = bestStep; r < total; r += bestStep) {
    if (r - 1 < bestStep * 0.55) continue;
    if (total - r < bestStep * 0.55) continue;
    labels.push(r);
  }
  labels.push(total);
  return labels;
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

  const isRankMode = config.timeline === "rank";
  const total = releases.length;

  // Calendar mode computation (songs2026) — unchanged
  const calendarData = useMemo(() => {
    const counts = new Array(TOTAL_CALENDAR_TICKS).fill(0);
    if (isRankMode || releases.length === 0) {
      return {
        tickHeights: counts.map(() => 6),
        songTickPositions: [] as number[],
        selectedTickFloat: 0,
        selectedMonth: 0,
      };
    }

    const rawTicks = releases.map((r) => {
      const doy = getDayOfYear(r.addedAt);
      return Math.min(TOTAL_CALENDAR_TICKS - 1, Math.floor(doy / 3));
    });

    const uniqueRawCount = new Set(rawTicks).size;
    const isClustered =
      uniqueRawCount <= Math.max(4, Math.floor(releases.length * 0.25));

    const positions: number[] = releases.map((_, idx) => {
      const raw = rawTicks[idx];
      if (releases.length <= 1) return raw;
      if (isClustered) {
        const normalized = idx / (releases.length - 1);
        const distributed = 6 + normalized * (TOTAL_CALENDAR_TICKS - 14);
        return distributed * 0.78 + raw * 0.22;
      }
      return raw + (idx / releases.length) * 0.85;
    });

    positions.forEach((pos) => {
      const tIdx = Math.max(
        0,
        Math.min(TOTAL_CALENDAR_TICKS - 1, Math.round(pos))
      );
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
      ? Math.min(11, Math.floor((activePos / TOTAL_CALENDAR_TICKS) * 12))
      : releases[selectedIndex]?.month ?? 0;

    return {
      tickHeights: heights,
      songTickPositions: positions,
      selectedTickFloat: activePos,
      selectedMonth: activeMonth,
    };
  }, [isRankMode, releases, selectedIndex]);

  // Rank ruler mode computation (2026 Recap)
  const rankData = useMemo(() => {
    if (!isRankMode || total === 0) {
      return {
        tickHeights: [] as number[],
        groupSize: 1,
        selectedTickIdx: 0,
        rankLabels: [] as number[],
        nearestLabelIdx: 0,
      };
    }

    const groupSize = total <= 150 ? 1 : Math.ceil(total / 150);
    const tickCount = Math.ceil(total / groupSize);
    const maxDuration = Math.max(
      1,
      ...releases.map((r) => (r.durationSec > 0 ? r.durationSec : 0))
    );

    const heights: number[] = [];
    for (let t = 0; t < tickCount; t++) {
      const start = t * groupSize;
      const end = Math.min(total, start + groupSize);
      let durSum = 0;
      let durCount = 0;
      for (let i = start; i < end; i++) {
        if (releases[i].durationSec > 0) {
          durSum += releases[i].durationSec;
          durCount++;
        }
      }
      const bucketDuration = durCount > 0 ? durSum / durCount : 0;
      const durRatio = bucketDuration / maxDuration;
      const seed =
        Math.abs(Math.sin((t + 1) * 12.9898 + 78.233) * 43758.5453) % 1;
      const jitter = (seed * 2 - 1) * 3; // ±3px
      const h = Math.max(
        5,
        Math.min(30, Math.round(8 + durRatio * 20 + jitter))
      );
      heights.push(h);
    }

    const clampedIdx = Math.max(0, Math.min(total - 1, selectedIndex));
    const selectedRank = releases[clampedIdx]?.rank ?? clampedIdx + 1;
    const selectedTickIdx = Math.min(
      tickCount - 1,
      Math.floor(clampedIdx / groupSize)
    );

    const rankLabels = computeRankLabels(total);
    let nearestLabelIdx = 0;
    let bestDist = Infinity;
    rankLabels.forEach((lblRank, i) => {
      const dist = Math.abs(lblRank - selectedRank);
      if (dist < bestDist) {
        bestDist = dist;
        nearestLabelIdx = i;
      }
    });

    return {
      tickHeights: heights,
      groupSize,
      selectedTickIdx,
      rankLabels,
      nearestLabelIdx,
    };
  }, [isRankMode, releases, selectedIndex, total]);

  const scrubToClientX = (clientX: number) => {
    if (!rulerRef.current || total === 0) return;
    const rect = rulerRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));

    if (isRankMode) {
      const bestIdx = total <= 1 ? 0 : Math.round(relX * (total - 1));
      if (bestIdx !== selectedIndex) {
        onSelectIndex(bestIdx);
      }
      return;
    }

    const targetTick = relX * (TOTAL_CALENDAR_TICKS - 1);
    let bestIdx = 0;
    let bestDist = Infinity;
    calendarData.songTickPositions.forEach((pos, idx) => {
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

  const clampedSelectedIndex = Math.max(0, Math.min(Math.max(0, total - 1), selectedIndex));

  const markerPercent = isRankMode
    ? total > 1
      ? (clampedSelectedIndex / (total - 1)) * 100
      : 0
    : TOTAL_CALENDAR_TICKS > 1
    ? (calendarData.selectedTickFloat / (TOTAL_CALENDAR_TICKS - 1)) * 100
    : 0;

  const activeTickHeights = isRankMode
    ? rankData.tickHeights
    : calendarData.tickHeights;
  const filledCutoff = isRankMode
    ? rankData.selectedTickIdx
    : Math.round(calendarData.selectedTickFloat);

  const rulerEl = (
    <div
      ref={rulerRef}
      role="slider"
      aria-label={
        isRankMode
          ? `${config.playlistName} rank ruler`
          : "2026 playlist addition timeline"
      }
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={clampedSelectedIndex + 1}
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
        justifyContent:
          activeTickHeights.length <= 1 ? "flex-start" : "space-between",
        cursor: "pointer",
        paddingBottom: "4px",
      }}
    >
      {/* Vertical Ticks */}
      {activeTickHeights.map((h, i) => {
        const isFilled = i <= filledCutoff;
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

      {/* Sliding Red Marker: 5px red dot above a 1px red vertical line taller than ticks */}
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

        {/* 1px red vertical line taller than ticks */}
        <span
          style={{
            width: "1px",
            height: isRankMode ? "32px" : "30px",
            backgroundColor: "var(--accent)",
            display: "block",
          }}
        />
      </div>
    </div>
  );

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
          .timeline-rank-endcap {
            display: none !important;
          }
        }
      `}</style>

      {isRankMode ? (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "14px",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            {rulerEl}

            {/* Rank Labels Row Below Ruler: #1  10  20 ... N */}
            <div
              style={{
                position: "relative",
                height: "22px",
                marginTop: "6px",
              }}
            >
              {rankData.rankLabels.map((lblRank, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === rankData.rankLabels.length - 1;
                const isAnchor = idx % 3 === 0;
                const isNearest = idx === rankData.nearestLabelIdx;
                const pct =
                  total > 1 ? ((lblRank - 1) / (total - 1)) * 100 : 0;
                const translateX = isFirst
                  ? "0%"
                  : isLast
                  ? "-100%"
                  : "-50%";

                return (
                  <span
                    key={lblRank}
                    onClick={() => {
                      const targetIdx = Math.max(
                        0,
                        Math.min(total - 1, lblRank - 1)
                      );
                      onSelectIndex(targetIdx);
                    }}
                    style={{
                      position: "absolute",
                      left: `${pct}%`,
                      top: 0,
                      transform: `translateX(${translateX})`,
                      fontFamily: "var(--font-ui)",
                      fontVariantNumeric: "tabular-nums",
                      fontSize: isAnchor ? "14.5px" : "14px",
                      fontWeight: isNearest ? 700 : 500,
                      color:
                        isNearest || isAnchor
                          ? "var(--ink)"
                          : "var(--muted)",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      lineHeight: 1.4,
                      transition: "color 0.25s ease, font-weight 0.25s ease",
                    }}
                  >
                    {isFirst ? `#${lblRank}` : `${lblRank}`}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Right End-Cap showing total "N SONGS" (hidden below 900px) */}
          <div
            className="mono-tiny timeline-rank-endcap"
            style={{
              height: "38px",
              display: "flex",
              alignItems: "flex-end",
              paddingBottom: "4px",
              color: "var(--muted)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {total} {total === 1 ? "SONG" : "SONGS"}
          </div>
        </div>
      ) : (
        <>
          {rulerEl}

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
              const isSelectedMonth = mIdx === calendarData.selectedMonth;

              return (
                <span
                  key={label}
                  onClick={() => {
                    // Scrub to nearest song to this month's center
                    const targetTick =
                      ((mIdx + 0.5) / 12) * (TOTAL_CALENDAR_TICKS - 1);
                    let bestIdx = 0;
                    let bestDist = Infinity;
                    calendarData.songTickPositions.forEach((pos, idx) => {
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
                    fontWeight: isSelectedMonth
                      ? 700
                      : isQuarterAnchor
                      ? 500
                      : 400,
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
        </>
      )}
    </div>
  );
}
