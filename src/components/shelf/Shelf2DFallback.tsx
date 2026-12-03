import React from "react";
import type { Release } from "../../types/release";

interface Shelf2DFallbackProps {
  releases: Release[];
  croppedCovers: Record<string, string>;
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  onOpenDetail: () => void;
}

export default function Shelf2DFallback({
  releases,
  croppedCovers,
  selectedIndex,
  onSelectIndex,
  onOpenDetail,
}: Shelf2DFallbackProps) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        gap: "16px",
      }}
    >
      <div className="mono-tiny" style={{ color: "var(--muted)" }}>
        2D ARCHIVE SHELF (WEBGL FALLBACK)
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "18px",
          overflowX: "auto",
          maxWidth: "100%",
          padding: "24px 32px",
          scrollbarWidth: "thin",
        }}
      >
        {releases.map((item, idx) => {
          const isSelected = idx === selectedIndex;
          const coverSrc =
            croppedCovers[item.id] ||
            `/api/cover?url=${encodeURIComponent(item.coverUrl)}`;

          return (
            <button
              key={`${item.code}-${item.id}-${idx}`}
              type="button"
              onClick={() => {
                if (isSelected) {
                  onOpenDetail();
                } else {
                  onSelectIndex(idx);
                }
              }}
              data-interactive="true"
              style={{
                flexShrink: 0,
                width: isSelected ? "240px" : "150px",
                height: isSelected ? "240px" : "150px",
                border: `4px solid ${item.spineColor}`,
                padding: 0,
                background: item.spineColor,
                cursor: "pointer",
                position: "relative",
                boxShadow: isSelected
                  ? "0 20px 42px rgba(17, 17, 17, 0.24)"
                  : "0 8px 18px rgba(17, 17, 17, 0.12)",
                transition:
                  "width 0.35s var(--ease-move), height 0.35s var(--ease-move), box-shadow 0.35s var(--ease-move)",
              }}
            >
              <img
                src={coverSrc}
                alt={`${item.title} — ${item.artist}`}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  display: "block",
                }}
              />
              <span
                className="mono-tiny"
                style={{
                  position: "absolute",
                  top: "8px",
                  right: "8px",
                  background: "rgba(17, 17, 17, 0.78)",
                  color: "#FFFFFF",
                  padding: "3px 6px",
                }}
              >
                {item.code}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
