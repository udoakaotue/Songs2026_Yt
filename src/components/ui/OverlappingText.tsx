import React, { useEffect, useRef, useState } from "react";

interface OverlappingTextProps {
  text: string;
  className?: string;
  style?: React.CSSProperties;
  scrambleMono?: boolean;
  align?: "left" | "center" | "right";
}

const SCRAMBLE_GLYPHS = "0123456789ABCDEF/#·—+×";

function scrambleString(target: string, progress: number): string {
  if (progress >= 1) return target;
  const len = target.length;
  let out = "";
  for (let i = 0; i < len; i++) {
    const ch = target[i];
    if (ch === " " || ch === "—" || ch === "·" || ch === "-") {
      out += ch;
      continue;
    }
    const revealThreshold = (i / Math.max(1, len)) * 0.6 + 0.2;
    if (progress >= revealThreshold) {
      out += ch;
    } else {
      const idx = Math.floor((i * 7 + Math.floor(progress * 20) * 3) % SCRAMBLE_GLYPHS.length);
      out += SCRAMBLE_GLYPHS[idx];
    }
  }
  return out;
}

/**
 * Renders text that transitions with a 0.35s overlap when `text` changes:
 * - Old string blurs out (0 -> 5px) and shifts up 6px while fading out
 * - New string blurs in (5px -> 0) from 6px below while fading in
 * - Optional brief character scrambling on mono strings
 */
export default function OverlappingText({
  text,
  className = "",
  style,
  scrambleMono = false,
  align = "center",
}: OverlappingTextProps) {
  const prevTextRef = useRef<string>(text);
  const [outgoingText, setOutgoingText] = useState<string | null>(null);
  const [displayCurrent, setDisplayCurrent] = useState<string>(text);
  const [animKey, setAnimKey] = useState<number>(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (text === prevTextRef.current) {
      setDisplayCurrent(text);
      return;
    }

    const oldText = prevTextRef.current;
    prevTextRef.current = text;
    setOutgoingText(oldText);
    setAnimKey((k) => k + 1);

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }

    const start = performance.now();
    const duration = 350; // 0.35s overlap per spec

    const tick = (now: number) => {
      const elapsed = now - start;
      const p = Math.min(1, elapsed / duration);

      if (scrambleMono) {
        setDisplayCurrent(scrambleString(text, Math.min(1, elapsed / 250)));
      } else {
        setDisplayCurrent(text);
      }

      if (p < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        setDisplayCurrent(text);
        setOutgoingText(null);
        rafRef.current = null;
      }
    };

    if (scrambleMono) {
      setDisplayCurrent(scrambleString(text, 0.1));
    } else {
      setDisplayCurrent(text);
    }
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [text, scrambleMono]);

  const justifyContent =
    align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center";

  return (
    <span
      className={className}
      style={{
        position: "relative",
        display: "inline-grid",
        alignItems: "center",
        justifyItems: align,
        justifyContent,
        verticalAlign: "bottom",
        ...style,
      }}
    >
      {outgoingText !== null && (
        <span
          key={`out-${animKey}`}
          aria-hidden="true"
          className="overlap-text-outgoing"
          style={{
            gridArea: "1 / 1",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: "100%",
            pointerEvents: "none",
          }}
        >
          {outgoingText}
        </span>
      )}
      <span
        key={`in-${animKey}`}
        className={outgoingText !== null ? "overlap-text-incoming" : ""}
        style={{
          gridArea: "1 / 1",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          maxWidth: "100%",
        }}
      >
        {displayCurrent}
      </span>
    </span>
  );
}
