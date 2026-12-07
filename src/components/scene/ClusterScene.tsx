import { Edges, Grid, Html, OrbitControls, OrthographicCamera } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import * as THREE from "three";
import { workloadIcon } from "@/lib/kyverno/workload-icon";
import { layoutCluster, PLATFORM_H, type ClusterLayout, type Slot } from "@/lib/kyverno/layout";
import type { Outcome, ResourceResult } from "@/lib/kyverno/types";

// WebGL materials cannot read CSS tokens; these mirror the status colors in src/styles.css.
const C = {
  ink: "#2c3a57",
  line: "#cfc8b9",
  section: "#b8b09f",
  slab: "#ebe6dc",
  pending: "#9fb1cf",
  idle: "#d3cdc0",
  unknown: "#8a8f9c",
  allow: "#2f9462",
  audit: "#e3a322",
  warn: "#ead36a",
  block: "#d2433b",
  mutate: "#3a7fd0",
  generate: "#8457cf",
};

interface Look {
  color: THREE.Color;
  lift: number;
  opacity: number;
}
const look = (hex: string, lift = 0, opacity = 1): Look => ({ color: new THREE.Color(hex), lift, opacity });
const LOOK: Record<Outcome, Look> = {
  passed: look(C.allow),
  audited: look(C.audit),
  warned: look(C.warn),
  unknown: look(C.unknown),
  unmatched: look(C.idle),
  // Rejected resources hover above a red plate: they never land in the namespace.
  blocked: look(C.block, 1.25, 0.82),
};
const PENDING = look(C.pending);

export interface ClusterSceneProps {
  resources: ResourceResult[];
  revision: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  groupBy: "namespace" | "node";
  focusRequest: number;
  fitRequest: number;
  onGroupSelect: (group: string) => void;
  labels: { outcome: Record<Outcome, string>; clusterScoped: string };
  /** Called on every rendered frame so the parent can detect a dead GL pipeline. */
  onFrame?: () => void;
  /** Shown when WebGL renders nothing (no context or no frames). */
  fallbackText?: string;
}

type Vec3 = [number, number, number];

// A fixed DOM home for the tags: without it drei's Html re-creates every tag's React root on startup.
const TagPortal = createContext<RefObject<HTMLElement> | null>(null);

function Tag({
  position,
  children,
  strong,
  hidden,
}: {
  position: Vec3;
  children: ReactNode;
  strong?: boolean;
  hidden?: boolean;
}) {
  const portal = useContext(TagPortal);
  // Tags stay mounted and fade instead: unmounting drei's Html mid-frame logs React root errors.
  return (
    <Html
      center
      position={position}
      zIndexRange={[5, 0]}
      style={{ pointerEvents: "none", opacity: hidden ? 0 : 1 }}
      {...(portal ? { portal } : {})}
    >
      <div
        className={
          strong
            ? "select-none whitespace-nowrap rounded-sm bg-foreground px-1.5 py-0.5 font-mono text-[10px] font-medium text-background"
            : "select-none whitespace-nowrap rounded-sm border bg-card/90 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
        }
      >
        {children}
      </div>
    </Html>
  );
}

const grow = (o: THREE.Object3D | null, target: number, k: number) => {
  if (!o) return;
  const next = o.scale.x + (target - o.scale.x) * k;
  o.scale.setScalar(Math.max(next, 0.001));
  o.visible = next > 0.02;
};

function Item({
  slot,
  res,
  revision,
  selected,
  hovered,
  reduced,
  onSelect,
  onHover,
}: {
  slot: Slot;
  res: ResourceResult;
  revision: number;
  selected: boolean;
  hovered: boolean;
  reduced: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const body = useRef<THREE.Group>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const plate = useRef<THREE.Mesh>(null);
  const flag = useRef<THREE.Group>(null);
  const chip = useRef<THREE.Mesh>(null);
  const wait = useRef(0);

  // After each save the scan sweeps left to right; a block settles when the scan reaches it.
  useEffect(() => {
    wait.current = reduced ? 0 : 0.25 + slot.frac * 1.1;
  }, [revision, slot.frac, reduced]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.2);
    wait.current = Math.max(0, wait.current - dt);
    const settled = wait.current === 0;
    const target = settled ? LOOK[res.outcome] : PENDING;
    const k = reduced ? 1 : 1 - Math.exp(-7 * dt);
    if (body.current) body.current.position.y += (target.lift - body.current.position.y) * k;
    if (mat.current) {
      mat.current.color.lerp(target.color, k);
      mat.current.opacity += (target.opacity - mat.current.opacity) * k;
    }
    grow(plate.current, settled && res.outcome === "blocked" ? 1 : 0, k);
    grow(flag.current, settled && res.outcome === "audited" ? 1 : 0, k);
    grow(chip.current, settled && res.mutated ? 1 : 0, k);
  });

  const shape = res.kind === "Pod" ? "pod" : res.kind === "Namespace" ? "namespace" : "other";
  const h = shape === "pod" ? 0.8 : shape === "namespace" ? 0.24 : 0.55;
  return (
    <group position={[slot.x, PLATFORM_H, slot.z]}>
      <mesh position={[0, 0.015, 0]} visible={selected || hovered}>
        <boxGeometry args={[1.25, 0.03, 1.25]} />
        <meshStandardMaterial color={C.ink} transparent opacity={selected ? 0.6 : 0.25} />
      </mesh>
      <mesh ref={plate} position={[0, 0.95, 0]} scale={0.001} visible={false}>
        <boxGeometry args={[1.15, 0.07, 1.15]} />
        <meshStandardMaterial color={C.block} roughness={0.9} />
        <Edges color={C.ink} />
      </mesh>
      <group ref={body}>
        <mesh
          position={[0, h / 2, 0]}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(res.id);
          }}
          onPointerOver={(e) => {
            e.stopPropagation();
            onHover(res.id);
          }}
          onPointerOut={() => onHover(null)}
        >
          {shape === "pod" ? (
            <boxGeometry args={[0.8, h, 0.8]} />
          ) : shape === "namespace" ? (
            <cylinderGeometry args={[0.5, 0.5, h, 6]} />
          ) : (
            <boxGeometry args={[1.1, h, 0.8]} />
          )}
          <meshStandardMaterial ref={mat} color={C.pending} roughness={0.85} transparent />
          <Edges color={C.ink} />
        </mesh>
        <mesh ref={chip} position={[0.2, h + 0.14, 0.2]} scale={0.001} visible={false}>
          <boxGeometry args={[0.28, 0.28, 0.28]} />
          <meshStandardMaterial color={C.mutate} roughness={0.8} />
          <Edges color={C.ink} />
        </mesh>
        <group ref={flag} position={[-0.25, h, -0.25]} scale={0.001} visible={false}>
          <mesh position={[0, 0.35, 0]}>
            <boxGeometry args={[0.05, 0.7, 0.05]} />
            <meshStandardMaterial color={C.ink} />
          </mesh>
          <mesh position={[0.2, 0.55, 0]}>
            <boxGeometry args={[0.36, 0.26, 0.04]} />
            <meshStandardMaterial color={C.audit} />
            <Edges color={C.ink} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

function Rig({ layout, selectedId, focusRequest, fitRequest, onFit }: {
  layout: ClusterLayout; selectedId: string | null; focusRequest: number; fitRequest: number; onFit?: (() => void) | undefined;
}) {
  const { camera, size } = useThree();
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const initialized = useRef(false);
  const target = useRef<THREE.Vector3 | null>(null);
  const fit = (): boolean => {
    if (!(camera instanceof THREE.OrthographicCamera) || !controls.current || size.width <= 0 || size.height <= 0) {
      return false;
    }
    const cx = (layout.minX + layout.maxX) / 2;
    const cz = (layout.minZ + layout.maxZ) / 2;
    const spanX = layout.maxX - layout.minX;
    const spanZ = layout.maxZ - layout.minZ;
    camera.position.set(cx + 2.5, 10, cz + 12);
    controls.current.target.set(cx, 0.6, cz);
    controls.current.update();
    camera.zoom = Math.min(size.width / (spanX + 0.25 * spanZ + 2), size.height / (0.13 * spanX + 0.62 * spanZ + 4.5));
    camera.updateProjectionMatrix();
    target.current = null;
    return true;
  };
  useEffect(() => {
    if (!initialized.current && fit()) {
      initialized.current = true;
      onFit?.();
    }
  });
  useEffect(() => { if (fitRequest > 0) fit(); }, [fitRequest]);
  useEffect(() => {
    if (!focusRequest || !selectedId) return;
    const slot = layout.platforms.flatMap((p) => p.slots).find((s) => s.id === selectedId);
    if (slot) target.current = new THREE.Vector3(slot.x, 0.6, slot.z);
  }, [focusRequest]);
  useFrame((_, delta) => {
    if (!initialized.current && fit()) {
      initialized.current = true;
      onFit?.();
    }
    if (!target.current || !controls.current) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const k = reduced ? 1 : 1 - Math.exp(-7 * Math.min(delta, 0.1));
    const offset = target.current.clone().sub(controls.current.target).multiplyScalar(k);
    controls.current.target.add(offset);
    camera.position.add(offset);
    controls.current.update();
    if (controls.current.target.distanceTo(target.current) < 0.01) target.current = null;
  });
  return <OrbitControls ref={controls} enableZoom enablePan enableDamping dampingFactor={0.12}
    minZoom={2} maxZoom={250} minPolarAngle={0.5} maxPolarAngle={1.35} />;
}

const NS_TAGS = 40;
const GEN_TAGS = 10;

function World({ resources, revision, selectedId, onSelect, labels, groupBy, focusRequest, fitRequest, onGroupSelect, onFrame, onFit }: ClusterSceneProps & { onFit?: (() => void) | undefined }) {
  const layout = useMemo(() => layoutCluster(resources, groupBy), [resources, groupBy]);
  const byId = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const reduced = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const scan = useRef<THREE.Mesh>(null);
  const sweep = useRef(2);

  useEffect(() => {
    sweep.current = reduced ? 2 : -0.25 / 1.1;
  }, [revision, reduced]);
  useEffect(() => {
    document.body.style.cursor = hoverId ? "pointer" : "";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hoverId]);

  useFrame((_, delta) => {
    onFrame?.();
    sweep.current += Math.min(delta, 0.2) / 1.1;
    const p = sweep.current;
    if (scan.current) {
      scan.current.visible = p > 0 && p < 1;
      scan.current.position.x = layout.minX + (layout.maxX - layout.minX) * Math.min(Math.max(p, 0), 1);
    }
  });

  const slots = layout.platforms.flatMap((p) => p.slots);
  const gens = layout.platforms.flatMap((p) => p.generated);
  const tagFor = (id: string | null) => {
    const slot = slots.find((s) => s.id === id);
    const res = id ? byId.get(id) : undefined;
    if (!slot || !res) return null;
    const lift = res.outcome === "blocked" ? 1.25 : 0;
    return {
      position: [slot.x, PLATFORM_H + lift + 1.45, slot.z] as Vec3,
      text: `${workloadIcon(res.labels ?? {}, res.images).icon} · ${res.kind} · ${res.name} · ${labels.outcome[res.outcome]}`,
    };
  };
  const selectedTag = tagFor(selectedId);
  const hoverTag = hoverId !== selectedId ? tagFor(hoverId) : null;
  const cz = (layout.minZ + layout.maxZ) / 2;
  const spanZ = layout.maxZ - layout.minZ;

  return (
    <>
      <Rig layout={layout} selectedId={selectedId} focusRequest={focusRequest} fitRequest={fitRequest} onFit={onFit} />
      <ambientLight intensity={1.5} />
      <directionalLight position={[6, 12, 8]} intensity={1.6} />
      <Grid
        infiniteGrid
        cellSize={1}
        cellThickness={0.6}
        cellColor={C.line}
        sectionSize={5}
        sectionThickness={1}
        sectionColor={C.section}
        fadeDistance={80}
        fadeStrength={1}
      />

      {layout.platforms.map((p) => (
        <group key={p.name}>
          <mesh position={[p.x, PLATFORM_H / 2, p.z]}>
            <boxGeometry args={[p.w, PLATFORM_H, p.d]} />
            <meshStandardMaterial color={C.slab} roughness={0.9} />
            <Edges color={C.ink} />
          </mesh>
          {p.generated.map((g, i) => (
            <mesh key={`${g.kind}-${g.name}-${i}`} position={[g.x, PLATFORM_H + 0.4, g.z]}>
              <boxGeometry args={[0.8, 0.8, 0.12]} />
              <meshStandardMaterial color={C.generate} roughness={0.9} />
              <Edges color={C.ink} />
            </mesh>
          ))}
        </group>
      ))}

      {Array.from({ length: NS_TAGS }, (_, i) => {
        const p = layout.platforms[i];
        const flagged = p?.slots.filter((slot) => {
          const outcome = byId.get(slot.id)?.outcome;
          return outcome === "blocked" || outcome === "audited" || outcome === "warned" || outcome === "unknown";
        }).length ?? 0;
        return (
          <Tag key={i} position={p ? [p.x, 0.1, p.z + p.d / 2 + 0.55] : [0, 0, 0]} hidden={!p} strong>
            {p ? `${p.name === "__cluster__" ? labels.clusterScoped : p.name === "__unscheduled__" ? "No node" : p.name === "__nonpod__" ? "Other" : p.name} · ${p.slots.length}${flagged ? ` · ⚑ ${flagged}` : ""}` : ""}
          </Tag>
        );
      })}
      {Array.from({ length: GEN_TAGS }, (_, i) => {
        const g = gens[i];
        return (
          <Tag key={i} position={g ? [g.x, PLATFORM_H + 1.15, g.z] : [0, 0, 0]} hidden={!g}>
            {g?.kind ?? ""}
          </Tag>
        );
      })}

      {resources.length > 200 ? layout.platforms.map((p) => {
        const flagged = p.slots.filter((slot) => {
          const outcome = byId.get(slot.id)?.outcome;
          return outcome === "blocked" || outcome === "audited" || outcome === "warned" || outcome === "unknown";
        }).length;
        return <mesh key={`aggregate-${p.name}`} position={[p.x, PLATFORM_H + 0.45, p.z]} onClick={(e) => { e.stopPropagation(); onGroupSelect(p.name); }}>
          <boxGeometry args={[Math.max(1, p.w - 0.4), 0.8, Math.max(1, p.d - 0.4)]} />
          <meshStandardMaterial color={flagged ? C.audit : C.allow} transparent opacity={0.7} />
          <Edges color={C.ink} />
        </mesh>;
      }) : slots.map((slot) => {
        const res = byId.get(slot.id);
        return res ? (
          <Item
            key={slot.id}
            slot={slot}
            res={res}
            revision={revision}
            selected={slot.id === selectedId}
            hovered={slot.id === hoverId}
            reduced={reduced}
            onSelect={onSelect}
            onHover={setHoverId}
          />
        ) : null;
      })}

      {slots.length <= 40 && slots.map((slot) => {
        const res = byId.get(slot.id);
        if (!res || res.kind !== "Pod") return null;
        const icon = workloadIcon(res.labels ?? {}, res.images).icon;
        const glyph = { postgresql: "◉", redis: "◆", nginx: "◈", grafana: "▥", generic: "□" }[icon];
        return <Tag key={`icon-${slot.id}`} position={[slot.x, PLATFORM_H + (res.outcome === "blocked" ? 1.25 : 0) + 0.6, slot.z]}>{glyph}</Tag>;
      })}

      <mesh ref={scan} position={[0, 1.4, cz]} visible={false}>
        <boxGeometry args={[0.05, 2.8, spanZ + 1]} />
        <meshStandardMaterial color={C.ink} transparent opacity={0.16} />
      </mesh>

      <Tag position={selectedTag?.position ?? [0, 0, 0]} hidden={!selectedTag} strong>
        {selectedTag?.text ?? ""}
      </Tag>
      <Tag position={hoverTag?.position ?? [0, 0, 0]} hidden={!hoverTag}>
        {hoverTag?.text ?? ""}
      </Tag>
    </>
  );
}

export default function ClusterScene(props: ClusterSceneProps) {
  const [ready, setReady] = useState(false);
  const [fitted, setFitted] = useState(false);
  const [stalled, setStalled] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const frames = useRef(0);
  // A context can be created while the GPU process renders nothing (blocked
  // GPU, lost context): if no frame arrives shortly after creation, treat the
  // scene as unavailable and show the fallback instead of an empty canvas.
  useEffect(() => {
    if (!ready || stalled) return;
    const t = setTimeout(() => {
      if (frames.current === 0) setStalled(true);
    }, 2500);
    return () => clearTimeout(t);
  }, [ready, stalled]);
  if (stalled) {
    return (
      <div className="flex h-full items-center justify-center p-3 text-center text-sm text-muted-foreground" data-testid="no-webgl">
        {props.fallbackText ?? "3D scene unavailable"}
      </div>
    );
  }
  return (
    <div ref={wrap} className="relative h-full w-full overflow-hidden" data-scene-ready={ready ? "" : undefined} data-scene-fitted={fitted ? "" : undefined}>
      <Canvas dpr={[1, 2]} gl={{ antialias: true, alpha: true }} onCreated={() => setReady(true)}>
        <OrthographicCamera makeDefault position={[2.5, 10, 12]} near={-80} far={160} zoom={30} />
        <TagPortal.Provider value={wrap as RefObject<HTMLElement>}>
          <World {...props} onFrame={() => { frames.current += 1; }} onFit={() => setFitted(true)} />
        </TagPortal.Provider>
      </Canvas>
    </div>
  );
}
