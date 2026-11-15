import React, { useEffect, useRef, useState } from "react";
import gsap from "gsap";

/**
 * Section C — zero-lag cursor.
 * - Mounted once at the app root; never unmounted during page changes.
 * - No React state per mouse move: refs + one shared gsap.ticker callback.
 * - Dot (6px) is written inside the pointermove handler via gsap.quickSetter.
 * - Ring (36px) uses frame-rate-independent smoothing: 1 - exp(-dt * 22) (~45ms trail).
 * - Hover states change scale & opacity only.
 */
const INTERACTIVE_SELECTOR =
  "button, a, [role='slider'], [role='button'], [data-interactive='true']";

export default function CustomCursor() {
  const dotRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const [isTouch] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(pointer: coarse)").matches ||
        !window.matchMedia("(hover: hover)").matches
      : false
  );

  useEffect(() => {
    if (isTouch) return;
    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) return;

    document.documentElement.classList.add("has-custom-cursor");

    const setDotX = gsap.quickSetter(dot, "x", "px") as (v: number) => void;
    const setDotY = gsap.quickSetter(dot, "y", "px") as (v: number) => void;
    const setRingX = gsap.quickSetter(ring, "x", "px") as (v: number) => void;
    const setRingY = gsap.quickSetter(ring, "y", "px") as (v: number) => void;

    // Center the elements on their origin with xPercent/yPercent once (transform stays translate3d)
    gsap.set([dot, ring], { xPercent: -50, yPercent: -50, force3D: true });

    const target = { x: -100, y: -100 };
    const ringPos = { x: -100, y: -100 };
    let hasMoved = false;
    let interactive = false;
    let visible = false;

    const setHover = (next: boolean) => {
      if (next === interactive) return;
      interactive = next;
      gsap.to(ring, {
        scale: next ? 1.45 : 1,
        opacity: next ? 1 : 0.55,
        duration: 0.25,
        ease: "power3.out",
        overwrite: "auto",
      });
      gsap.to(dot, {
        scale: next ? 0.5 : 1,
        duration: 0.2,
        ease: "power3.out",
        overwrite: "auto",
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      target.x = e.clientX;
      target.y = e.clientY;
      setDotX(e.clientX);
      setDotY(e.clientY);

      if (!hasMoved) {
        hasMoved = true;
        ringPos.x = e.clientX;
        ringPos.y = e.clientY;
      }
      if (!visible) {
        visible = true;
        gsap.to([dot], { opacity: 1, duration: 0.2, overwrite: "auto" });
        gsap.to([ring], { opacity: interactive ? 1 : 0.55, duration: 0.2, overwrite: "auto" });
      }

      const el = e.target as Element | null;
      const isInteractive =
        (el && typeof el.closest === "function" && el.closest(INTERACTIVE_SELECTOR) !== null) ||
        document.body.style.cursor === "pointer";
      setHover(Boolean(isInteractive));
    };

    const onLeave = () => {
      visible = false;
      gsap.to([dot, ring], { opacity: 0, duration: 0.2, overwrite: "auto" });
    };

    const tick = (_time: number, deltaMs: number) => {
      const dt = Math.min(0.1, deltaMs / 1000);
      const alpha = 1 - Math.exp(-dt * 22);
      ringPos.x += (target.x - ringPos.x) * alpha;
      ringPos.y += (target.y - ringPos.y) * alpha;
      setRingX(ringPos.x);
      setRingY(ringPos.y);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    gsap.ticker.add(tick);

    (window as any).__IWASHERE_CURSOR_STATE__ = () => ({
      target: { ...target },
      ring: { ...ringPos },
    });

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      gsap.ticker.remove(tick);
      document.documentElement.classList.remove("has-custom-cursor");
      delete (window as any).__IWASHERE_CURSOR_STATE__;
    };
  }, [isTouch]);

  if (isTouch) return null;

  const base: React.CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    pointerEvents: "none",
    zIndex: 9999,
    willChange: "transform",
    contain: "layout paint style",
    borderRadius: "50%",
    opacity: 0,
  };

  return (
    <>
      <div
        ref={ringRef}
        aria-hidden="true"
        style={{
          ...base,
          width: "36px",
          height: "36px",
          border: "1px solid rgba(17, 17, 17, 0.45)",
        }}
      />
      <div
        ref={dotRef}
        aria-hidden="true"
        style={{
          ...base,
          width: "6px",
          height: "6px",
          backgroundColor: "#111111",
        }}
      />
    </>
  );
}
