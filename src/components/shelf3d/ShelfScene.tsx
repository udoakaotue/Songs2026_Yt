import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import * as THREE from "three";
import type { Release } from "../../types/release";
import {
  getBackCoverTexture,
  getFrontCoverTexture,
  getLabelTexture,
  getPlatterTexture,
  getRailTexture,
  getSpineTexture,
  getVinylBumpTexture,
  getVinylTexture,
} from "../../utils/shelfTextures";

export interface HoveredSpineInfo {
  codeNumber: string;
  title: string;
  x: number;
  y: number;
}

export interface ScreenBoxProjection {
  cx: number; // px
  cy: number; // px
  size: number; // px
}

export interface PickAnimState {
  tlTime: number; // 0..3.90s master timeline time
  dimOthers: number; // 0..1 (t: 0.00 -> 0.35s)
  shelfVinylShrink: number; // 0..1 (t: 0.00 -> 0.25s, power2.out)
  stageMorph: number; // 0..1 (t: 0.25 -> 0.65s, expo.inOut)
  platterAlpha: number; // 0..1 (t: 0.28 -> 0.48s, 0.2s fade in gap)
  vinylDrop: number; // 0..1 (t: 0.55 -> 0.95s, expo.out)
  vinylHoldGrow: number; // 0..1 (t: 0.95 -> 1.30s, none -> +3% growth)
  logS: number; // 0..Math.log(140) (t: 1.30 -> 2.10s exponential zoom)
  vinylCenterDrift: number; // 0..1 (t: 1.30 -> 1.80s, power2.inOut)
  sheenWash: number; // 0..1 (t: 1.50 -> 1.80s pink-lavender reflection)
  canvasPaused: boolean; // true when hole > viewport diagonal (t >= 2.02s)
  cameraPush: number;
  circleWipe: number;
  sharedFlight: number;
  vinylScreenPct: { x: number; y: number };
  vinylScreenPx: { x: number; y: number; vw: number; vh: number };
  coverProj: ScreenBoxProjection;
  vinylProj: ScreenBoxProjection;
}

export interface CarouselController {
  addWheelDelta: (delta: number) => void;
  stepBy: (delta: number) => void;
  jumpToIndex: (index: number) => void;
  getFloatPos: () => number;
}

interface ShelfSceneProps {
  releases: Release[];
  croppedCovers: Record<string, string>;
  selectedIndex: number;
  onSelectIndex: (newIndex: number) => void;
  onCarouselFrame?: (activeRealIndex: number, frac: number, floatPos: number) => void;
  onHoverSpine: (info: HoveredSpineInfo | null) => void;
  onClickSelectedCover?: () => void;
  onVinylScreenSync?: () => void;
  pickAnimRef?: React.MutableRefObject<PickAnimState>;
  carouselRef?: React.MutableRefObject<CarouselController | null>;
  isPlaying?: boolean;
  reducedMotion?: boolean;
  frozen?: boolean;
}

// Section D: Scale & Cylinder Geometry (matched to video 00:00–00:17)
const COVER_SIZE = 1.38;
const SPINE_DEPTH = COVER_SIZE * 0.22; // ~0.304 (packs 6–7 spines per side)
const CYLINDER_RADIUS = 7.4;
const ANGULAR_STEP_DEG = 2.95;
const ANGULAR_STEP_RAD = (ANGULAR_STEP_DEG * Math.PI) / 180; // ~0.0515 rad
const FADE_START_RAD = (56 * Math.PI) / 180;
const FADE_END_RAD = (66 * Math.PI) / 180;
const OMEGA_33_RPM = (33.333333 / 60) * Math.PI * 2; // 3.4906585 rad/s (33 1/3 rpm)

// World coordinates of the turntable platter deck in the opened shelf gap (00:04–00:05)
const PLATTER_POS = {
  x: 0.56,
  y: -COVER_SIZE / 2 - 0.005,
  z: 0.08,
};

// Pre-allocated scratch vectors for zero-GC useFrame projection
const _projVec = new THREE.Vector3();
const _rayVec = new THREE.Vector3();
const _worldTargetVec = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function easeOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

function wrapOffset(diff: number, total: number): number {
  if (total <= 0) return 0;
  let d = ((diff % total) + total) % total;
  if (d > total / 2) d -= total;
  return d;
}

/**
 * Pure per-record transform from continuous offset `d` around cylinder R = 7.4.
 * Matches video frames 00:00–00:17:
 * - Selected cover aligns in height with neighbor spines and sits cleanly on the rail (y = 0).
 * - At rest (|d| >= 1), neighbors stand spine-out; mid-scroll (|d| ~ 0.5), both open in a wave.
 * - During stageMorph (00:04, 00:05, 00:10), left+selected shift left and right spines shift right
 *   to open the platter gap while exposing d=1's back cover & spine plus 3–4 right spines.
 */
function computeSlotTransform(
  d: number,
  isMobile: boolean,
  stageMorph = 0,
  vinylDrop = 0,
  isPlaying = false
) {
  const absD = Math.abs(d);

  // Smooth focus curve: 1 at d=0, ~0.36 at |d|=0.5, 0 at |d|>=0.92
  const f = Math.pow(1 - smoothstep(0, 0.92, absD), 1.45);

  // Concave clearance integral + mid-turn separation bell so two turning covers at |d|~0.5 NEVER collide,
  // while resting spines at |d|>=1 sit snugly against the center cover.
  const clearRad = isMobile ? 0.068 : 0.072;
  const clampedOne = Math.min(1, absD);
  const concaveClear = Math.sin(clampedOne * (Math.PI / 2));
  const midTurnSep = Math.sin(clampedOne * Math.PI) * (isMobile ? 0.032 : 0.036);

  let theta = d * ANGULAR_STEP_RAD;
  if (d < 0) {
    theta -= clearRad * concaveClear + midTurnSep;
  } else if (d > 0) {
    theta += (clearRad + 0.004) * concaveClear + midTurnSep;
  }

  // Part 1 (0.25–0.65, expo.inOut):
  // Selected cover slides left by ~11% of viewport width (-0.0792 rad on R=7.4);
  // Boxes to its right slide right by ~16% of viewport width (+0.115 rad);
  // Far-left boxes move left by ~4% of viewport width (-0.029 rad), tapering from -0.075 rad at d=-1.
  if (stageMorph > 0) {
    if (Math.abs(d) <= 0.45) {
      theta -= stageMorph * 0.0792;
    } else if (d < -0.45) {
      const farLeftT = smoothstep(0.9, 3.2, Math.abs(d));
      const leftShift = THREE.MathUtils.lerp(0.075, 0.029, farLeftT);
      theta -= stageMorph * leftShift;
    } else {
      theta += stageMorph * 0.115;
    }
  }

  const radius = isMobile ? 6.4 : CYLINDER_RADIUS;
  const x = Math.sin(theta) * radius;
  // Subtle forward Z offset so selected cover stands out cleanly while staying on the rail
  const z = (Math.cos(theta) - 1) * radius + f * 0.15;
  // Keep bottom edge locked to y = -COVER_SIZE / 2 even with the subtle hero scale boost (1 + f * 0.05)
  const y = f * (COVER_SIZE * 0.025);

  // Keep rotY strictly <= Math.PI/2 - 0.03 on the left side so blank box backs NEVER show during turns
  const spineRotY =
    theta >= 0
      ? Math.PI / 2 - theta * 0.78
      : Math.PI / 2 - 0.035 + theta * 0.12;
  const selectedRotY = 0.11; // ~6.3° so selected box's own colored spine shows on its left edge
  let rotY = THREE.MathUtils.lerp(spineRotY, selectedRotY, f);

  // Right neighbor (d ≈ 1): during stageMorph (00:04, 00:05, 00:10), shows both its back cover (-Z) and spine (-X)
  const rightBump = Math.exp(-Math.pow((d - 1.0) / 0.42, 2));
  if (rightBump > 0.001 && stageMorph > 0.001) {
    const morphRightRotY = Math.PI / 2 - theta * 0.72;
    rotY = THREE.MathUtils.lerp(rotY, morphRightRotY, rightBump * stageMorph);
  }

  // Edge opacity fade between 56° and 66°
  const absTheta = Math.abs(theta);
  const edgeOpacity = 1 - smoothstep(FADE_START_RAD, FADE_END_RAD, absTheta);

  // Vinyl peek during scroll turn (00:01, 00:12) or when actively playing, plus full slide-out on pick (00:05)
  const turnBell = Math.sin(smoothstep(0.06, 0.78, absD) * Math.PI);
  const turnPeek = absD > 0.06 && absD < 0.78 ? turnBell * 0.44 : 0;
  const playPeek = isPlaying && f > 0.8 ? f * 0.52 : 0;
  const pickOut = f > 0.5 ? vinylDrop : 0;
  const vinylSlideOut = Math.max(turnPeek, playPeek, pickOut);

  return { x, y, z, rotY, theta, f, edgeOpacity, vinylSlideOut };
}

/**
 * Curved brushed-metal shelf rail beneath the boxes with dashed black strip.
 * Placed strictly below y = -COVER_SIZE / 2 so rotating records and vinyl never clip it.
 */
function ShelfRail({
  isMobile,
}: {
  isMobile: boolean;
  pickAnimRef?: React.MutableRefObject<PickAnimState>;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const railTex = useMemo(() => getRailTexture(), []);
  const radius = isMobile ? 6.4 : CYLINDER_RADIUS;

  const { frontStripGeo, topLipGeo, shadowGeo } = useMemo(() => {
    const segments = 96;
    const maxAngle = FADE_END_RAD;
    const stripHeight = 0.16;
    const railDepth = 1.65;
    const frontOffset = 0.38;
    const railTopY = -COVER_SIZE / 2 - 0.012;

    const fGeo = new THREE.PlaneGeometry(1, stripHeight, segments, 1);
    const fPos = fGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const u = fPos.getX(i);
      const v = fPos.getY(i);
      const theta = u * 2 * maxAngle;
      const r = radius + frontOffset;
      const x = Math.sin(theta) * r;
      const z = (Math.cos(theta) - 1) * radius + frontOffset;
      const baseY = railTopY - stripHeight / 2;
      fPos.setXYZ(i, x, baseY + v, z);
    }
    fGeo.computeVertexNormals();

    const tGeo = new THREE.PlaneGeometry(1, railDepth, segments, 1);
    const tPos = tGeo.attributes.position;
    for (let i = 0; i < tPos.count; i++) {
      const u = tPos.getX(i);
      const depthOffset = tPos.getY(i); // -railDepth/2 .. +railDepth/2
      const theta = u * 2 * maxAngle;
      const zLocal = frontOffset - (depthOffset + railDepth / 2);
      const r = radius + zLocal;
      const x = Math.sin(theta) * r;
      const z = (Math.cos(theta) - 1) * radius + zLocal;
      tPos.setXYZ(i, x, railTopY, z);
    }
    tGeo.computeVertexNormals();

    const sGeo = new THREE.PlaneGeometry(1, 0.22, segments, 1);
    const sPos = sGeo.attributes.position;
    for (let i = 0; i < sPos.count; i++) {
      const u = sPos.getX(i);
      const v = sPos.getY(i);
      const theta = u * 2 * maxAngle;
      const r = radius + frontOffset - 0.04;
      const x = Math.sin(theta) * r;
      const z = (Math.cos(theta) - 1) * radius + frontOffset - 0.04;
      const baseY = railTopY - stripHeight - 0.11;
      sPos.setXYZ(i, x, baseY + v, z);
    }
    sGeo.computeVertexNormals();

    return { frontStripGeo: fGeo, topLipGeo: tGeo, shadowGeo: sGeo };
  }, [radius]);

  return (
    <group ref={groupRef}>
      <mesh geometry={topLipGeo} renderOrder={-1}>
        <meshStandardMaterial
          color="#DCDCD6"
          metalness={0.08}
          roughness={0.32}
          side={THREE.DoubleSide}
        />
      </mesh>

      <mesh geometry={frontStripGeo} renderOrder={-1}>
        <meshStandardMaterial
          map={railTex}
          metalness={0.08}
          roughness={0.36}
          side={THREE.DoubleSide}
        />
      </mesh>

      <mesh geometry={shadowGeo} renderOrder={-2}>
        <meshBasicMaterial
          color="#111111"
          transparent
          opacity={0.08}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

/**
 * Brushed-aluminium Turntable Platter surface & spindle that appears in the opened shelf gap
 * during stageMorph (frames 00:04, 00:05, 00:10), sitting cleanly on the shelf deck without
 * slicing through the rail or shadow.
 */
function TurntablePlatter({
  pickAnimRef,
}: {
  pickAnimRef?: React.MutableRefObject<PickAnimState>;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const discMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const spindleMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const platterTex = useMemo(() => getPlatterTexture(), []);
  const platterRadius = COVER_SIZE * 0.78;

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    if (pickAnimRef?.current.canvasPaused) return;
    const morph = pickAnimRef?.current.stageMorph ?? 0;
    const pAlpha = pickAnimRef?.current.platterAlpha ?? morph;
    const drop = pickAnimRef?.current.vinylDrop ?? 0;

    groupRef.current.visible = pAlpha > 0.005 || morph > 0.005;
    if (!groupRef.current.visible) return;

    // Rests on the shelf surface centered in the widening gap so the brushed conic sheen & specular wedge read clearly at t = 0.40
    groupRef.current.position.set(
      PLATTER_POS.x + 0.14,
      PLATTER_POS.y + 0.27,
      PLATTER_POS.z - 0.18
    );
    groupRef.current.rotation.set(-Math.PI / 2 + 0.42, 0, 0);
    groupRef.current.scale.set(1.36, 0.66, 1);

    if (drop > 0.05 && platterTex) {
      platterTex.rotation += delta * 0.25;
    }

    const visAlpha = Math.max(pAlpha, morph * 0.92);
    if (discMatRef.current) discMatRef.current.opacity = visAlpha;
    if (spindleMatRef.current) spindleMatRef.current.opacity = visAlpha;
  });

  return (
    <group ref={groupRef} visible={false} renderOrder={-1}>
      <mesh position={[0, 0, 0]}>
        <circleGeometry args={[platterRadius, 64]} />
        <meshStandardMaterial
          ref={discMatRef}
          map={platterTex}
          transparent
          opacity={0}
          depthWrite={false}
          metalness={0.08}
          roughness={0.26}
        />
      </mesh>

      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0.015]}>
        <cylinderGeometry args={[0.014, 0.018, 0.032, 24]} />
        <meshStandardMaterial
          ref={spindleMatRef}
          color="#2A2A28"
          transparent
          opacity={0}
          metalness={0.35}
          roughness={0.25}
        />
      </mesh>
    </group>
  );
}

/**
 * Drifting color particles emitted when hovering the selected cover.
 */
function CoverHoverParticles({ active, color }: { active: boolean; color: string }) {
  const groupRef = useRef<THREE.Group>(null);
  const particles = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => ({
        x: Math.sin(i * 2.1) * 0.72 * COVER_SIZE * 0.5,
        y: Math.cos(i * 1.7) * 0.72 * COVER_SIZE * 0.5,
        speed: 0.35 + (i % 5) * 0.12,
        phase: i * 0.8,
        size: 0.026 + (i % 3) * 0.012,
      })),
    []
  );

  useFrame(({ clock }) => {
    if (!groupRef.current) return;
    const t = clock.getElapsedTime();
    groupRef.current.children.forEach((child, idx) => {
      const p = particles[idx];
      const mesh = child as THREE.Mesh;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      const cycle = (t * p.speed + p.phase) % 1;
      mesh.position.x = p.x + Math.sin(t * 1.5 + p.phase) * 0.08;
      mesh.position.y = -COVER_SIZE * 0.35 + cycle * COVER_SIZE * 0.85;
      mesh.position.z = SPINE_DEPTH / 2 + 0.06;
      const targetAlpha = active ? Math.sin(cycle * Math.PI) * 0.65 : 0;
      mat.opacity = THREE.MathUtils.lerp(mat.opacity, targetAlpha, 0.12);
    });
  });

  return (
    <group ref={groupRef}>
      {particles.map((p, i) => (
        <mesh key={i}>
          <circleGeometry args={[p.size, 14]} />
          <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * Single physical 3D Record Box + Peeking / Platter-Dropping Vinyl Disc
 * with per-record ripple lag (Section E).
 */
function RecordBoxItem({
  release,
  croppedUrl,
  virtualSlot,
  scrollPosRef,
  isSelected,
  pickAnimRef,
  isPlaying,
  isMobile,
  lowRes,
  onSelect,
  onHoverSpine,
  onClickSelectedCover,
  onVinylScreenSync,
}: {
  release: Release;
  croppedUrl?: string;
  virtualSlot: number;
  scrollPosRef: React.MutableRefObject<number>;
  isSelected: boolean;
  pickAnimRef?: React.MutableRefObject<PickAnimState>;
  isPlaying?: boolean;
  isMobile: boolean;
  lowRes: boolean;
  onSelect: () => void;
  onHoverSpine: (info: HoveredSpineInfo | null) => void;
  onClickSelectedCover?: () => void;
  onVinylScreenSync?: () => void;
}) {
  const { camera, size: viewportSize } = useThree();
  const groupRef = useRef<THREE.Group>(null);
  const boxMeshRef = useRef<THREE.Mesh>(null);
  const vinylGroupRef = useRef<THREE.Group>(null);
  const vinylSpinMeshRef = useRef<THREE.Mesh>(null);
  const vinylPhysMatRef = useRef<THREE.MeshPhysicalMaterial>(null);
  const labelMeshRef = useRef<THREE.Mesh>(null);
  const labelPulseMeshRef = useRef<THREE.Mesh>(null);
  const sheenSweepMeshRef = useRef<THREE.Mesh>(null);
  const shimmerMeshRef = useRef<THREE.Mesh>(null);

  const [hovered, setHovered] = useState(false);
  const hoverLiftRef = useRef(0);
  const coverScaleRef = useRef(1);
  const recordPosRef = useRef<number>(scrollPosRef.current);
  const vinylSpeedRef = useRef<number>(0);
  const freeSpinAngleRef = useRef<number>(0);

  const spineTex = useMemo(() => getSpineTexture(release), [release]);
  const frontTex = useMemo(
    () => getFrontCoverTexture(release, croppedUrl, lowRes),
    [release, croppedUrl, lowRes]
  );
  const backTex = useMemo(() => getBackCoverTexture(release), [release]);
  const vinylTex = useMemo(() => getVinylTexture(release), [release]);
  const vinylBumpTex = useMemo(() => getVinylBumpTexture(), []);
  // Pre-warm 2048×2048 high-res label texture on selected & nearby slots so zero texture generation occurs during zoom
  const labelTex = useMemo(
    () => (lowRes ? null : getLabelTexture(release)),
    [release, lowRes]
  );

  // Part 2b: Upper-60% soft pink-lavender (#E8CFE3 -> #F7ECF4) groove-modulated clearcoat reflection
  const sheenTex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 1024;
    c.height = 1024;
    const ctx = c.getContext("2d");
    if (ctx) {
      const cx = 512;
      const cy = 512;
      const outerR = 496;
      const innerR = outerR * 0.246;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
      ctx.arc(cx, cy, innerR, 0, Math.PI * 2, true);
      ctx.clip("evenodd");

      // 1. Base pink-lavender reflection wash (#F7ECF4 -> #E8CFE3)
      const baseGrad = ctx.createLinearGradient(0, 16, 0, 660);
      baseGrad.addColorStop(0.0, "#F7ECF4");
      baseGrad.addColorStop(0.45, "#E8CFE3");
      baseGrad.addColorStop(1.0, "#E8CFE3");
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, 1024, 680);

      // 2. Full 360° concentric dark groove rings + lighter bevel ridges (no start/stop chord seam!)
      for (let r = innerR + 6; r < outerR - 4; r += 4) {
        const idx = Math.floor((r - innerR) / 4);
        const isBevel = idx % 7 === 0;
        const isDarkGroove = idx % 2 === 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        if (isBevel) {
          ctx.strokeStyle = "rgba(255, 250, 254, 0.72)";
          ctx.lineWidth = 2.0;
        } else if (isDarkGroove) {
          ctx.strokeStyle = "rgba(22, 14, 20, 0.76)";
          ctx.lineWidth = 1.8;
        } else {
          ctx.strokeStyle = "rgba(247, 236, 244, 0.42)";
          ctx.lineWidth = 1.2;
        }
        ctx.stroke();
      }

      // 3. Smooth vertical mask over the upper ~60% of the disc (y = 0 -> 650) with soft cosine fade
      ctx.globalCompositeOperation = "destination-in";
      const maskGrad = ctx.createLinearGradient(0, 16, 0, 660);
      maskGrad.addColorStop(0.0, "rgba(255, 255, 255, 0.92)");
      maskGrad.addColorStop(0.35, "rgba(255, 255, 255, 0.84)");
      maskGrad.addColorStop(0.65, "rgba(255, 255, 255, 0.45)");
      maskGrad.addColorStop(0.85, "rgba(255, 255, 255, 0.14)");
      maskGrad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
      ctx.fillStyle = maskGrad;
      ctx.fillRect(0, 0, 1024, 1024);

      ctx.restore();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = 8;
    return t;
  }, []);

  // Section D: Box side/top/bottom faces use warm paper tones (#EAE8E1 / #DCDAD2)
  const materials = useMemo(() => {
    const paperSide = "#EAE8E1";
    const paperEdge = "#DCDAD2";

    return [
      new THREE.MeshStandardMaterial({
        color: paperEdge,
        roughness: 0.78,
        transparent: true,
        opacity: 1,
      }),
      new THREE.MeshStandardMaterial({
        map: spineTex,
        roughness: 0.5,
        metalness: 0.04,
        transparent: true,
        opacity: 1,
      }),
      new THREE.MeshStandardMaterial({
        color: paperSide,
        roughness: 0.72,
        transparent: true,
        opacity: 1,
      }),
      new THREE.MeshStandardMaterial({
        color: paperEdge,
        roughness: 0.85,
        transparent: true,
        opacity: 1,
      }),
      new THREE.MeshStandardMaterial({
        map: frontTex,
        roughness: 0.42,
        metalness: 0.04,
        transparent: true,
        opacity: 1,
      }),
      new THREE.MeshStandardMaterial({
        map: backTex,
        roughness: 0.56,
        metalness: 0.03,
        transparent: true,
        opacity: 1,
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [release.id]);

  useEffect(() => {
    materials[1].map = spineTex;
    materials[4].map = frontTex;
    materials[5].map = backTex;
  }, [materials, spineTex, frontTex, backTex]);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    if (pickAnimRef?.current.canvasPaused) return;
    const dt = Math.min(0.05, delta);

    const tlTime = pickAnimRef?.current.tlTime ?? 0;
    const dimOthers = pickAnimRef?.current.dimOthers ?? 0;
    const shelfVinylShrink = pickAnimRef?.current.shelfVinylShrink ?? 0;
    const stageMorph = pickAnimRef?.current.stageMorph ?? 0;
    const vinylDrop = pickAnimRef?.current.vinylDrop ?? 0;
    const vinylHoldGrow = pickAnimRef?.current.vinylHoldGrow ?? 0;
    const logS = pickAnimRef?.current.logS ?? 0;
    const vinylCenterDrift = pickAnimRef?.current.vinylCenterDrift ?? 0;
    const sheenWash = pickAnimRef?.current.sheenWash ?? 0;

    // Synchronized position across all slots so adjacent turning covers never drift or collide
    recordPosRef.current = scrollPosRef.current;
    const d = virtualSlot - recordPosRef.current;
    const tf = computeSlotTransform(
      d,
      isMobile,
      stageMorph,
      vinylDrop,
      Boolean(isPlaying && isSelected)
    );

    // Rule: Do not blur, fade or scale the shelf during the pick transition.
    const baseEmbedDim = release.embeddable === false ? 0.55 : 1.0;
    const scalarColor = baseEmbedDim;

    const finalOpacity = tf.edgeOpacity;
    groupRef.current.visible = finalOpacity > 0.02;

    const needsAlpha = finalOpacity < 0.995;
    for (let i = 0; i < 6; i++) {
      if (materials[i].transparent !== needsAlpha) {
        materials[i].transparent = needsAlpha;
        materials[i].needsUpdate = true;
      }
      materials[i].opacity = finalOpacity;
      if (i === 1 || i === 4 || i === 5) {
        materials[i].color.setScalar(scalarColor);
      }
    }

    // Section E: Hover spine lift (~12px / 0.11 units) with expo-like smoothing (dt * 9)
    const targetLift = hovered && !isSelected && dimOthers < 0.05 ? 0.11 : 0;
    hoverLiftRef.current +=
      (targetLift - hoverLiftRef.current) * (1 - Math.exp(-dt * 9));

    // Keep selected cover the exact same on-screen size from t = 0 to t = 1.30
    const targetScale =
      hovered && isSelected && dimOthers < 0.01 && tlTime <= 0.001 ? 1.02 : 1.0;
    if (tlTime > 0.001) {
      coverScaleRef.current = 1.0;
    } else {
      coverScaleRef.current +=
        (targetScale - coverScaleRef.current) * (1 - Math.exp(-dt * 10));
    }

    groupRef.current.position.set(
      tf.x,
      tf.y + hoverLiftRef.current * 0.55,
      tf.z + hoverLiftRef.current
    );
    groupRef.current.rotation.set(0, tf.rotY, 0);
    groupRef.current.updateMatrixWorld();

    // Make the selected album stand out prominently (+5% hero scale)
    const heroScale = (1 + tf.f * 0.05) * coverScaleRef.current;
    if (boxMeshRef.current) {
      boxMeshRef.current.scale.setScalar(heroScale);
      boxMeshRef.current.position.x = 0;
    }

    if (shimmerMeshRef.current) {
      const mat = shimmerMeshRef.current.material as THREE.MeshBasicMaterial;
      const targetShimmer =
        hovered && isSelected && dimOthers < 0.05 && tlTime <= 0.001 ? 0.11 : 0;
      mat.opacity = THREE.MathUtils.lerp(mat.opacity, targetShimmer, 0.12);
    }

    // Vinyl choreography:
    // - 0.00–0.25s: small vinyl peeking in front of the selected cover shrinks to a point and disappears by 0.25
    // - 0.55–0.95s: vinyl slides out of the sleeve's right edge, along the platter, to the centre of the gap (62% W, 45% H)
    // - 0.95–1.30s: holds in the gap, spinning at 33 1/3 rpm, and grows slightly (~3%)
    // - 1.30–2.10s: exponential zoom S = exp(logS) about its label centre while drifting to (50% W, 47% H)
    if (vinylGroupRef.current && vinylSpinMeshRef.current) {
      if (isSelected && tlTime > 0.001) {
        if (tlTime < 0.55) {
          // 0.00–0.25s: small peeking vinyl at the selected cover's right edge shrinks to a dot at t = 0.25 and disappears right after
          if (tlTime <= 0.255) {
            vinylGroupRef.current.visible = true;
            const shrink = Math.min(1, shelfVinylShrink);
            const dotScale = THREE.MathUtils.lerp(0.36, 0.055, shrink);
            vinylGroupRef.current.position.set(
              THREE.MathUtils.lerp(COVER_SIZE * 0.36, COVER_SIZE * 0.49, shrink),
              0,
              SPINE_DEPTH / 2 + 0.015
            );
            vinylGroupRef.current.rotation.set(0, 0, 0);
            vinylGroupRef.current.scale.setScalar(dotScale);
          } else {
            vinylGroupRef.current.visible = false;
            vinylGroupRef.current.scale.setScalar(0.0001);
          }
        } else {
          // t >= 0.55: Main vinyl emergence, hold, and exponential zoom
          vinylGroupRef.current.visible = true;

          // Compute exact world target for the gap rest (62% W, 45% H) -> screen centre (50% W, 47% H)
          const targetPctX = THREE.MathUtils.lerp(62.0, 50.0, vinylCenterDrift);
          const targetPctY = THREE.MathUtils.lerp(45.0, 47.0, vinylCenterDrift);
          const ndcX = (targetPctX / 50) - 1;
          const ndcY = 1 - (targetPctY / 50);
          const targetWorldZ = tf.z;

          _rayVec.set(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position);
          const tRay = (targetWorldZ - camera.position.z) / (_rayVec.z || -1);
          const gapWorldX = camera.position.x + _rayVec.x * tRay;
          const gapWorldY = camera.position.y + _rayVec.y * tRay;

          // At t = 0.55 (vinylDrop = 0), vinyl starts inside the sleeve behind the cover's right edge
          const sleeveWorldX = tf.x + 0.04;
          const sleeveWorldY = gapWorldY;
          const sleeveWorldZ = tf.z - 0.02;

          _worldTargetVec.set(
            THREE.MathUtils.lerp(sleeveWorldX, gapWorldX, vinylDrop),
            THREE.MathUtils.lerp(sleeveWorldY, gapWorldY, vinylDrop),
            THREE.MathUtils.lerp(sleeveWorldZ, targetWorldZ, vinylDrop)
          );
          groupRef.current.worldToLocal(_worldTargetVec);
          vinylGroupRef.current.position.copy(_worldTargetVec);

          // Upright and facing the camera squarely (world rotation = 0, 0, 0)
          vinylGroupRef.current.rotation.set(0, -tf.rotY, 0);

          // Scale: grows ~3% during 0.95–1.30 hold, then S = exp(logS) from 1.30–2.10
          const S = Math.exp(logS);
          const baseRestScale = 0.99; // 0.39 * viewportHeight at S = 1.0
          const preHoldFactor = 0.97 + 0.03 * vinylHoldGrow;
          const finalScale = baseRestScale * preHoldFactor * S;
          vinylGroupRef.current.scale.setScalar(finalScale);

          // Render in front of cover & neighbour boxes once in the gap (t >= 0.85) so it overlaps both cleanly
          const renderInFront = tlTime >= 0.85;
          const order = renderInFront ? 100 : 2;
          vinylSpinMeshRef.current.renderOrder = order;
          if (vinylPhysMatRef.current) {
            if (vinylPhysMatRef.current.depthTest === renderInFront) {
              vinylPhysMatRef.current.depthTest = !renderInFront;
              vinylPhysMatRef.current.needsUpdate = true;
            }
          }
          if (labelMeshRef.current) {
            labelMeshRef.current.renderOrder = order + 1;
            const lMat = labelMeshRef.current.material as THREE.MeshBasicMaterial;
            if (lMat.depthTest === renderInFront) {
              lMat.depthTest = !renderInFront;
              lMat.needsUpdate = true;
            }
          }
          if (sheenSweepMeshRef.current) {
            sheenSweepMeshRef.current.renderOrder = order + 2;
          }

          // Spins at 33 1/3 rpm from the moment it emerges (t = 0.55)
          const elapsedSpin = Math.max(0, tlTime - 0.55);
          vinylSpinMeshRef.current.rotation.z =
            freeSpinAngleRef.current - elapsedSpin * OMEGA_33_RPM;

          // Part 2b: Between 1.50 and 1.80, soft pink-lavender reflection (#E8CFE3 -> #F7ECF4)
          // washes over the upper 60% of the disc while grooves stay visible as dark rings with lighter bevel.
          // Counter-rotate sheenSweepMeshRef against vinylSpinMeshRef so the reflection stays over the upper 60%!
          if (sheenSweepMeshRef.current) {
            const sMat = sheenSweepMeshRef.current.material as THREE.MeshBasicMaterial;
            if (tlTime >= 1.35 || vinylDrop > 0.05) {
              sheenSweepMeshRef.current.visible = true;
              const washBell =
                tlTime >= 1.45
                  ? smoothstep(1.45, 1.62, tlTime) * (1 - smoothstep(1.82, 1.98, tlTime))
                  : 0;
              const sweepTilt = (sheenWash - 0.5) * 0.28;
              sheenSweepMeshRef.current.rotation.z =
                -vinylSpinMeshRef.current.rotation.z + sweepTilt;
              sMat.opacity = Math.max(vinylDrop * 0.18, washBell * 0.88);
            } else {
              sheenSweepMeshRef.current.visible = false;
              sMat.opacity = 0;
            }
          }

          // Project vinyl centre to screen space every frame for the DOM hole (--cx, --cy, --r)
          if (pickAnimRef) {
            vinylGroupRef.current.getWorldPosition(_projVec);
            _projVec.project(camera);
            const vx = (_projVec.x * 0.5 + 0.5) * viewportSize.width;
            const vy = (-_projVec.y * 0.5 + 0.5) * viewportSize.height;
            pickAnimRef.current.vinylScreenPct = {
              x: (vx / Math.max(1, viewportSize.width)) * 100,
              y: (vy / Math.max(1, viewportSize.height)) * 100,
            };
            pickAnimRef.current.vinylScreenPx = {
              x: vx,
              y: vy,
              vw: viewportSize.width,
              vh: viewportSize.height,
            };
            onVinylScreenSync?.();
          }
        }
      } else {
        // Resting shelf / scroll peek / active playback state (t == 0)
        const basePeek = isSelected ? 0.36 : 0;
        const slide = Math.max(tf.vinylSlideOut, basePeek);
        const peekX = isSelected && tf.vinylSlideOut < 0.05
          ? COVER_SIZE * 0.36
          : slide * (COVER_SIZE * 0.42);
        vinylGroupRef.current.position.set(
          peekX,
          0,
          isSelected && tf.vinylSlideOut < 0.05 ? SPINE_DEPTH / 2 + 0.015 : -0.02
        );
        vinylGroupRef.current.rotation.set(0, 0, 0);
        const restScale =
          isSelected && tf.vinylSlideOut < 0.05
            ? 0.36
            : (0.68 + 0.16 * slide) * coverScaleRef.current;
        vinylGroupRef.current.scale.setScalar(restScale);
        vinylGroupRef.current.visible = slide > 0.01 && finalOpacity > 0.02;

        vinylSpinMeshRef.current.renderOrder = 0;
        if (vinylPhysMatRef.current && !vinylPhysMatRef.current.depthTest) {
          vinylPhysMatRef.current.depthTest = true;
          vinylPhysMatRef.current.needsUpdate = true;
        }
        if (labelMeshRef.current) {
          labelMeshRef.current.renderOrder = 1;
          const lMat = labelMeshRef.current.material as THREE.MeshBasicMaterial;
          if (!lMat.depthTest) {
            lMat.depthTest = true;
            lMat.needsUpdate = true;
          }
        }

        const targetOmega =
          slide > 0.01 && isPlaying && isSelected ? OMEGA_33_RPM : 0;
        vinylSpeedRef.current +=
          (targetOmega - vinylSpeedRef.current) * (1 - Math.exp(-dt * 5.0));
        freeSpinAngleRef.current -= vinylSpeedRef.current * dt;
        vinylSpinMeshRef.current.rotation.z = freeSpinAngleRef.current;

        if (sheenSweepMeshRef.current) {
          sheenSweepMeshRef.current.visible = false;
        }
      }

      if (labelPulseMeshRef.current) {
        const pMat = labelPulseMeshRef.current.material as THREE.MeshBasicMaterial;
        if (isSelected && isPlaying && tlTime <= 0.01) {
          labelPulseMeshRef.current.visible = true;
          const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.005);
          labelPulseMeshRef.current.scale.setScalar(1 + pulse * 0.055);
          pMat.opacity = 0.08 + pulse * 0.14;
        } else {
          labelPulseMeshRef.current.visible = false;
          pMat.opacity = 0;
        }
      }
    }
  });

  const codeNum = release.code.split("-")[1] || release.code;

  return (
    <group ref={groupRef}>
      <mesh
        ref={boxMeshRef}
        material={materials}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          document.body.style.cursor = "pointer";
          if (!isSelected) {
            onHoverSpine({
              codeNumber: codeNum,
              title: release.title.toUpperCase(),
              x: e.clientX,
              y: e.clientY,
            });
          } else {
            onHoverSpine(null);
          }
        }}
        onPointerMove={(e) => {
          e.stopPropagation();
          if (!isSelected) {
            onHoverSpine({
              codeNumber: codeNum,
              title: release.title.toUpperCase(),
              x: e.clientX,
              y: e.clientY,
            });
          }
        }}
        onPointerOut={(e) => {
          e.stopPropagation();
          setHovered(false);
          document.body.style.cursor = "default";
          onHoverSpine(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onHoverSpine(null);
          if (isSelected) {
            onClickSelectedCover?.();
          } else {
            onSelect();
          }
        }}
      >
        <boxGeometry args={[COVER_SIZE, COVER_SIZE, SPINE_DEPTH]} />
      </mesh>

      <mesh ref={shimmerMeshRef} position={[0, 0, SPINE_DEPTH / 2 + 0.004]}>
        <planeGeometry args={[COVER_SIZE, COVER_SIZE]} />
        <meshBasicMaterial color="#FFFFFF" transparent opacity={0} depthWrite={false} />
      </mesh>

      {isSelected && (
        <CoverHoverParticles
          active={hovered && isSelected}
          color={release.labelColor || release.spineColor}
        />
      )}

      <group ref={vinylGroupRef} position={[0, 0, SPINE_DEPTH * 0.16]}>
        <mesh
          ref={vinylSpinMeshRef}
          onClick={(e) => {
            e.stopPropagation();
            if (isSelected) {
              onClickSelectedCover?.();
            } else {
              onSelect();
            }
          }}
        >
          <planeGeometry args={[COVER_SIZE * 0.96, COVER_SIZE * 0.96]} />
          <meshPhysicalMaterial
            ref={vinylPhysMatRef}
            map={vinylTex}
            bumpMap={vinylBumpTex}
            bumpScale={0.016}
            clearcoat={1.0}
            clearcoatRoughness={0.14}
            sheen={1.0}
            sheenRoughness={0.24}
            sheenColor="#E8CFE3"
            transparent
            alphaTest={0.05}
            roughness={0.26}
            metalness={0.22}
            side={THREE.DoubleSide}
          />

          {/* Part 2c: Dedicated 2048×2048 high-res center label with mipmaps & anisotropy 16 */}
          {labelTex && (
            <mesh ref={labelMeshRef} position={[0, 0, 0.0025]}>
              <circleGeometry args={[0.161, 96]} />
              <meshBasicMaterial
                map={labelTex}
                transparent
                alphaTest={0.02}
                depthWrite={false}
              />
            </mesh>
          )}

          {/* Part 2b: Upper-60% pink-lavender clearcoat reflection with visible groove rings */}
          <mesh ref={sheenSweepMeshRef} position={[0, 0, 0.0015]} visible={false}>
            <circleGeometry args={[COVER_SIZE * 0.466, 96]} />
            <meshBasicMaterial
              map={sheenTex}
              transparent
              opacity={0}
              depthWrite={false}
              depthTest={false}
            />
          </mesh>
        </mesh>

        <mesh ref={labelPulseMeshRef} position={[0, 0, 0.005]} visible={false}>
          <circleGeometry args={[COVER_SIZE * 0.165, 32]} />
          <meshBasicMaterial color="#FFFFFF" transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
    </group>
  );
}

/**
 * Continuous carousel driver + Velocity Camera Rail (Section D, E, F).
 */
function CarouselAndCameraRig({
  viewportWidth,
  total,
  targetRef,
  posRef,
  arrowModeRef,
  lastInputTimeRef,
  isDraggingRef,
  pickAnimRef,
  onWindowCenterChange,
  onCarouselFrame,
  onSettleIndex,
}: {
  viewportWidth: number;
  total: number;
  targetRef: React.MutableRefObject<number>;
  posRef: React.MutableRefObject<number>;
  arrowModeRef: React.MutableRefObject<boolean>;
  lastInputTimeRef: React.MutableRefObject<number>;
  isDraggingRef: React.MutableRefObject<boolean>;
  pickAnimRef?: React.MutableRefObject<PickAnimState>;
  onWindowCenterChange: (slot: number) => void;
  onCarouselFrame?: (activeRealIndex: number, frac: number, floatPos: number) => void;
  onSettleIndex: (idx: number) => void;
}) {
  const { camera } = useThree();
  const prevPosRef = useRef<number>(posRef.current);
  const velocitySmoothRef = useRef<number>(0);
  const lastWindowSlotRef = useRef<number>(Math.round(posRef.current));
  const lastSettledIdxRef = useRef<number>(0);
  const snappedRef = useRef<boolean>(true);

  useFrame((_, delta) => {
    const dt = Math.min(0.05, Math.max(0.001, delta));
    const now = performance.now();

    // Section E: Snap target = Math.round(target) 140ms after last wheel/drag/key input
    if (!isDraggingRef.current && now - lastInputTimeRef.current > 140) {
      const rounded = Math.round(targetRef.current);
      if (Math.abs(targetRef.current - rounded) > 0.0001) {
        targetRef.current = rounded;
      }
      if (!snappedRef.current && total > 0 && Math.abs(posRef.current - rounded) < 0.03) {
        snappedRef.current = true;
        const idx = ((rounded % total) + total) % total;
        if (idx !== lastSettledIdxRef.current) {
          lastSettledIdxRef.current = idx;
          onSettleIndex(idx);
        }
      }
    } else {
      snappedRef.current = false;
    }

    // Smooth pos toward target (gain 9 for wheel/drag, 7 for arrows), clamped to max 6 records/sec
    const gain = arrowModeRef.current ? 7 : 9;
    const alpha = 1 - Math.exp(-dt * gain);
    let step = (targetRef.current - posRef.current) * alpha;
    const maxStep = 6.0 * dt;
    if (Math.abs(step) > maxStep) {
      step = Math.sign(step) * maxStep;
    }
    posRef.current += step;

    const roundedSlot = Math.round(posRef.current);
    if (roundedSlot !== lastWindowSlotRef.current) {
      lastWindowSlotRef.current = roundedSlot;
      onWindowCenterChange(roundedSlot);
    }

    if (total > 0 && onCarouselFrame) {
      const activeReal = ((roundedSlot % total) + total) % total;
      const frac = Math.abs(posRef.current - roundedSlot);
      onCarouselFrame(activeReal, frac, posRef.current);
    }

    // Carousel velocity for Velocity Camera Rail (Section E)
    const instVel = (posRef.current - prevPosRef.current) / dt;
    prevPosRef.current = posRef.current;
    velocitySmoothRef.current +=
      (instVel - velocitySmoothRef.current) * (1 - Math.exp(-dt * 12));
    const v = velocitySmoothRef.current;

    // Camera framing: NO dolly, FOV, yaw or roll change anywhere during pick transition!
    // The selected cover stays the exact same on-screen size from t = 0 to t = 1.30 (and beyond).
    const cam = camera as THREE.PerspectiveCamera;
    const isMob = viewportWidth <= 900;
    const isNarrowPhone = viewportWidth <= 480;

    const baseFov = isMob ? 34 : 33.4;
    const baseY = isMob ? 0.32 : 0.18;
    const baseZ = isNarrowPhone ? 8.0 : isMob ? 6.6 : 5.55;
    const baseLookY = isMob ? -0.05 : -0.22;

    const tlTime = pickAnimRef?.current.tlTime ?? 0;

    // Velocity camera rail adjustments (only when scrolling the shelf at t == 0)
    const railWeight = tlTime > 0.001 ? 0 : 1;
    const velFovAdd = Math.min(Math.abs(v) * 0.6, 3) * railWeight;
    const velYaw = v * 0.004 * railWeight;
    const velDollyBack = Math.abs(v) * 0.05 * railWeight;

    const finalX = 0;
    const finalY = baseY;
    const finalZ = baseZ + velDollyBack;

    const lookX = Math.sin(velYaw) * 2.5;
    const lookY = baseLookY;
    const lookZ = 0;

    cam.fov = baseFov + velFovAdd;
    cam.position.set(finalX, finalY, finalZ);
    _lookTarget.set(lookX, lookY, lookZ);
    cam.lookAt(_lookTarget);
    cam.updateProjectionMatrix();
  });

  return null;
}

export default function ShelfScene({
  releases,
  croppedCovers,
  selectedIndex,
  onSelectIndex,
  onCarouselFrame,
  onHoverSpine,
  onClickSelectedCover,
  onVinylScreenSync,
  pickAnimRef,
  carouselRef,
  isPlaying = false,
  frozen = false,
}: ShelfSceneProps) {
  const total = releases.length;
  const maxDpr =
    typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 1.5) : 1;
  const [dpr, setDpr] = useState<number>(maxDpr);
  const [viewportWidth, setViewportWidth] = useState<number>(
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const isMobile = viewportWidth <= 900;

  const targetRef = useRef<number>(selectedIndex);
  const posRef = useRef<number>(selectedIndex);
  const arrowModeRef = useRef<boolean>(false);
  const lastInputTimeRef = useRef<number>(0);
  const isDraggingRef = useRef<boolean>(false);
  const [centerAnchorSlot, setCenterAnchorSlot] = useState<number>(selectedIndex);

  const dragSamplesRef = useRef<{ t: number; x: number }[]>([]);
  const dragStartRef = useRef<{
    x: number;
    startTarget: number;
    moved: boolean;
  }>({ x: 0, startTarget: 0, moved: false });

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Sync external selectedIndex changes (e.g. timeline click, tracklist click)
  useEffect(() => {
    if (total === 0) return;
    const curRound = Math.round(targetRef.current);
    const curMod = ((curRound % total) + total) % total;
    if (curMod !== selectedIndex) {
      const delta = wrapOffset(selectedIndex - curMod, total);
      arrowModeRef.current = true;
      lastInputTimeRef.current = performance.now();
      targetRef.current = curRound + delta;
    }
  }, [selectedIndex, total]);

  // Expose continuous carousel controller to App.tsx (no wheel debounce!)
  useEffect(() => {
    if (!carouselRef) return;
    carouselRef.current = {
      addWheelDelta: (delta: number) => {
        arrowModeRef.current = false;
        lastInputTimeRef.current = performance.now();
        targetRef.current += delta * 0.0035;
      },
      stepBy: (delta: number) => {
        arrowModeRef.current = true;
        lastInputTimeRef.current = performance.now();
        targetRef.current = Math.round(targetRef.current) + delta;
      },
      jumpToIndex: (idx: number) => {
        if (total === 0) return;
        const curRound = Math.round(targetRef.current);
        const curMod = ((curRound % total) + total) % total;
        const d = wrapOffset(idx - curMod, total);
        arrowModeRef.current = true;
        lastInputTimeRef.current = performance.now();
        targetRef.current = curRound + d;
      },
      getFloatPos: () => posRef.current,
    };
    return () => {
      carouselRef.current = null;
    };
  }, [carouselRef, total]);

  const windowedSlots = useMemo(() => {
    if (total === 0) return [];
    // ±65° at 7.5°/record ≈ ±9..10 records
    const radiusCount = isMobile ? 7 : 10;
    const slots: {
      virtualSlot: number;
      realIndex: number;
      release: Release;
      lowRes: boolean;
    }[] = [];

    for (let offset = -radiusCount; offset <= radiusCount; offset++) {
      const virtualSlot = centerAnchorSlot + offset;
      const realIndex = ((virtualSlot % total) + total) % total;
      slots.push({
        virtualSlot,
        realIndex,
        release: releases[realIndex],
        lowRes: Math.abs(offset) > 8,
      });
    }
    return slots;
  }, [centerAnchorSlot, total, releases, isMobile]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((pickAnimRef?.current.stageMorph ?? 0) > 0.05) return;
    isDraggingRef.current = true;
    arrowModeRef.current = false;
    lastInputTimeRef.current = performance.now();
    dragStartRef.current = {
      x: e.clientX,
      startTarget: targetRef.current,
      moved: false,
    };
    dragSamplesRef.current = [{ t: performance.now(), x: e.clientX }];
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || total === 0) return;
    const now = performance.now();
    const dx = e.clientX - dragStartRef.current.x;
    if (Math.abs(dx) > 6) {
      dragStartRef.current.moved = true;
      onHoverSpine(null);
    }
    if (dragStartRef.current.moved) {
      // Section E: 1 record per 140px pointer delta
      targetRef.current = dragStartRef.current.startTarget - dx / 140;
      lastInputTimeRef.current = now;
      dragSamplesRef.current.push({ t: now, x: e.clientX });
      // Keep rolling 80ms velocity buffer
      dragSamplesRef.current = dragSamplesRef.current.filter((s) => now - s.t <= 80);
    }
  };

  const handlePointerUp = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const now = performance.now();
    lastInputTimeRef.current = now;
    if (dragStartRef.current.moved && dragSamplesRef.current.length >= 2) {
      const first = dragSamplesRef.current[0];
      const last = dragSamplesRef.current[dragSamplesRef.current.length - 1];
      const dtSec = Math.max(0.016, (last.t - first.t) / 1000);
      const vx = (last.x - first.x) / dtSec; // px/s
      const recordVel = -vx / 140;
      targetRef.current += Math.max(-4, Math.min(4, recordVel * 0.22));
    }
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        width: "100%",
        height: "100%",
        position: "relative",
        touchAction: "pan-y",
        userSelect: "none",
      }}
    >
      <Canvas
        frameloop={frozen ? "never" : "always"}
        dpr={dpr}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        onCreated={({ gl }) => {
          (window as any).__IWASHERE_GL_INFO__ = () => ({
            calls: gl.info.render.calls,
            frame: gl.info.render.frame,
            pixelRatio: gl.getPixelRatio(),
          });
        }}
      >
        <PerformanceMonitor
          bounds={() => [45, 58]}
          onDecline={() => setDpr(1)}
          onIncline={() => setDpr(maxDpr)}
        />
        <CarouselAndCameraRig
          viewportWidth={viewportWidth}
          total={total}
          targetRef={targetRef}
          posRef={posRef}
          arrowModeRef={arrowModeRef}
          lastInputTimeRef={lastInputTimeRef}
          isDraggingRef={isDraggingRef}
          pickAnimRef={pickAnimRef}
          onWindowCenterChange={setCenterAnchorSlot}
          onCarouselFrame={onCarouselFrame}
          onSettleIndex={onSelectIndex}
        />

        <ambientLight intensity={1.38} />
        <directionalLight position={[2.5, 5.5, 6.5]} intensity={1.15} />
        <directionalLight position={[-4.5, 3.0, 4.0]} intensity={0.45} />
        <pointLight position={[1.2, 1.5, 3.2]} intensity={0.55} />

        <ShelfRail isMobile={isMobile} pickAnimRef={pickAnimRef} />
        <TurntablePlatter pickAnimRef={pickAnimRef} />

        <group>
          {windowedSlots.map((slot) => {
            const isSelectedSlot = slot.virtualSlot === centerAnchorSlot;
            return (
              <RecordBoxItem
                key={slot.virtualSlot}
                release={slot.release}
                croppedUrl={croppedCovers[slot.release.id]}
                virtualSlot={slot.virtualSlot}
                scrollPosRef={posRef}
                isSelected={isSelectedSlot}
                pickAnimRef={pickAnimRef}
                isPlaying={isPlaying}
                isMobile={isMobile}
                lowRes={slot.lowRes}
                onSelect={() => {
                  if (!dragStartRef.current.moved) {
                    carouselRef?.current?.jumpToIndex(slot.realIndex);
                    onSelectIndex(slot.realIndex);
                  }
                }}
                onHoverSpine={onHoverSpine}
                onClickSelectedCover={onClickSelectedCover}
                onVinylScreenSync={onVinylScreenSync}
              />
            );
          })}
        </group>
      </Canvas>
    </div>
  );
}
