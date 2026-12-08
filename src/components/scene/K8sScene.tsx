import { Edges, Grid, Html, Line, OrbitControls, OrthographicCamera } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import * as THREE from "three";
import { K8S_PLATFORM_H, layoutK8sCluster } from "@/lib/k8s/layout";
import type {
  K8sBlockSlot,
  K8sClusterState,
  K8sFlowHop,
  K8sNodeState,
  K8sRelationType,
  K8sSceneLayout,
  K8sSlab,
  K8sWorkloadItem,
  Lang,
  TrafficTrace,
  Vec3,
} from "@/lib/k8s/types";
import { workloadIcon } from "@/lib/kyverno/workload-icon";

// WebGL materials cannot read CSS tokens; these mirror the status colors in src/styles.css.
const C = {
  ink: "#2c3a57",
  blueprint: "#335c9c",
  line: "#cfc8b9",
  section: "#b8b09f",
  slab: "#ebe6dc",
  slabCp: "#e2e7f2",
  slabEdge: "#e9e5f0",
  slabCordoned: "#eadbc2",
  slabUnsched: "#efe5dd",
  barTrack: "#d8d1c3",
  pending: "#9fb1cf",
  idle: "#d3cdc0",
  unknown: "#8a8f9c",
  allow: "#2f9462",
  audit: "#e3a322",
  warn: "#ead36a",
  block: "#d2433b",
  mutate: "#3a7fd0",
  generate: "#8457cf",
  verify: "#498791",
};

export interface K8sSceneProps {
  state: K8sClusterState;
  revision: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  activeTrace: TrafficTrace | null;
  traceRevision: number;
  focusRequest: number;
  fitRequest: number;
  lang: Lang;
}

interface Look {
  color: THREE.Color;
  lift: number;
  opacity: number;
  errorPlate: boolean;
  pendingHalo: boolean;
}

const makeLook = (
  hex: string,
  lift = 0,
  opacity = 1,
  errorPlate = false,
  pendingHalo = false,
): Look => ({
  color: new THREE.Color(hex),
  lift,
  opacity,
  errorPlate,
  pendingHalo,
});

const PENDING_SCAN = makeLook(C.pending);

const SLAB_TAGS = 16;
const CP_TAGS = 4;
const BLOCK_TAGS = 36;

const HOP_TRAVEL_OK = 0.82;
const HOP_TRAVEL_BLOCKED = 0.65;
const HOP_BLOCK_HOLD = 0.78;
const TRACE_END_PAUSE = 0.6;

// Fixed DOM home for Html labels so drei never recreates React roots on startup.
const TagPortal = createContext<RefObject<HTMLElement> | null>(null);

function Tag({
  position,
  children,
  strong,
  accent,
  hidden,
}: {
  position: Vec3;
  children: ReactNode;
  strong?: boolean;
  accent?: "ok" | "blocked" | undefined;
  hidden?: boolean;
}) {
  const portal = useContext(TagPortal);
  const className =
    accent === "blocked"
      ? "select-none whitespace-nowrap rounded-sm border border-block bg-block px-1.5 py-0.5 font-mono text-[10px] font-medium text-background shadow-xs"
      : accent === "ok"
        ? "select-none whitespace-nowrap rounded-sm border border-allow bg-allow px-1.5 py-0.5 font-mono text-[10px] font-medium text-background shadow-xs"
        : strong
          ? "select-none whitespace-nowrap rounded-sm bg-foreground px-1.5 py-0.5 font-mono text-[10px] font-medium text-background"
          : "select-none whitespace-nowrap rounded-sm border bg-card/90 px-1.5 py-0.5 font-mono text-[10px] text-foreground";

  // Tags stay mounted and fade instead: unmounting drei's Html mid-frame logs React root errors.
  return (
    <Html
      center
      position={position}
      zIndexRange={[5, 0]}
      style={{ pointerEvents: "none", opacity: hidden ? 0 : 1 }}
      {...(portal ? { portal } : {})}
    >
      <div className={className}>{children}</div>
    </Html>
  );
}

const grow = (o: THREE.Object3D | null, target: number, k: number) => {
  if (!o) return;
  const next = o.scale.x + (target - o.scale.x) * k;
  o.scale.setScalar(Math.max(next, 0.001));
  o.visible = next > 0.02;
};

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function utilColor(pct: number, normalHex: string): string {
  if (pct >= 0.85) return C.block;
  if (pct >= 0.65) return C.audit;
  return normalHex;
}

function itemLook(kind: string, item: K8sWorkloadItem | undefined): Look {
  if (kind === "Pod") {
    const phase = item?.phase;
    if (phase === "ConfigError" || item?.status === "Error") {
      return makeLook(C.block, 1.05, 0.86, true, false);
    }
    if (phase === "Pending" || item?.status === "Pending") {
      return makeLook(C.audit, 0.34, 0.94, false, true);
    }
    if (phase === "Terminating" || item?.status === "Terminating") {
      return makeLook(C.idle, 0.14, 0.64, false, false);
    }
    return makeLook(C.allow);
  }
  if (kind === "Service") {
    if (item?.status === "Error") return makeLook(C.block, 0.12, 0.92);
    const endpoints = item?.endpoints?.length ?? 0;
    return endpoints === 0 ? makeLook(C.audit) : makeLook(C.mutate);
  }
  if (kind === "Ingress") {
    if (item?.status === "Error") return makeLook(C.block);
    if (item?.status === "Pending") return makeLook(C.audit);
    return makeLook(C.generate);
  }
  if (kind === "ConfigMap" || kind === "Secret") {
    return makeLook(C.verify);
  }
  if (kind === "PersistentVolumeClaim") {
    if (item?.status === "Error") return makeLook(C.block);
    if (item?.status === "Unbound" || item?.status === "Pending") return makeLook(C.audit, 0.18, 0.92);
    return makeLook(C.verify);
  }
  if (kind === "NetworkPolicy" || kind === "ServiceAccount") {
    return makeLook(C.ink);
  }
  if (
    kind === "Role" ||
    kind === "ClusterRole" ||
    kind === "RoleBinding" ||
    kind === "ClusterRoleBinding"
  ) {
    return makeLook(C.generate);
  }
  if (kind === "Deployment" || kind === "ReplicaSet") {
    if (item?.status === "Error") return makeLook(C.block);
    if (item?.status === "Pending") return makeLook(C.audit);
    if (item?.status === "Healthy") return makeLook(C.allow);
    return makeLook(C.mutate);
  }
  if (kind === "External" || kind === "Client") {
    return makeLook(C.ink);
  }
  return makeLook(C.idle);
}

function blockHeight(kind: string): number {
  switch (kind) {
    case "Pod":
      return 0.78;
    case "Service":
      return 0.34;
    case "Ingress":
      return 0.78;
    case "ConfigMap":
    case "Secret":
      return 0.24;
    case "PersistentVolumeClaim":
      return 0.64;
    case "NetworkPolicy":
    case "Role":
    case "ClusterRole":
    case "RoleBinding":
    case "ClusterRoleBinding":
    case "ServiceAccount":
      return 0.88;
    case "Deployment":
    case "ReplicaSet":
      return 0.54;
    default:
      return 0.5;
  }
}

function shortBlockTag(slot: K8sBlockSlot, item: K8sWorkloadItem | undefined): string {
  const rawName = item?.name ?? slot.label;
  const trim = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

  if (slot.kind === "Pod") {
    const icon = item ? workloadIcon(item.labels, item.images).icon : "generic";
    const glyph: Record<string, string> = {
      postgresql: "◉",
      redis: "◆",
      nginx: "◈",
      grafana: "▥",
      generic: "□",
    };
    const mark =
      item?.phase === "ConfigError" || item?.status === "Error"
        ? " ✕"
        : item?.phase === "Pending"
          ? " ◷"
          : "";
    return `${glyph[icon] ?? "□"} ${trim(rawName, 11)}${mark}`;
  }
  const prefixMap: Record<string, string> = {
    Service: "Svc",
    Ingress: "Ing",
    ConfigMap: "CM",
    Secret: "Sec",
    PersistentVolumeClaim: "PVC",
    NetworkPolicy: "NetPol",
    ServiceAccount: "SA",
    Role: "Role",
    ClusterRole: "CRole",
    RoleBinding: "RB",
    ClusterRoleBinding: "CRB",
    Deployment: "Dep",
    ReplicaSet: "RS",
  };
  const prefix = prefixMap[slot.kind];
  return prefix ? `${prefix} · ${trim(rawName, 10)}` : trim(rawName, 13);
}

function buildArcCurve(from: Vec3, to: Vec3, lift: number): THREE.QuadraticBezierCurve3 {
  const a = new THREE.Vector3(from[0], Math.max(from[1], K8S_PLATFORM_H + 0.45), from[2]);
  const b = new THREE.Vector3(to[0], Math.max(to[1], K8S_PLATFORM_H + 0.45), to[2]);
  const dist = a.distanceTo(b);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.y = Math.max(a.y, b.y) + lift + Math.min(2.2, dist * 0.14);
  return new THREE.QuadraticBezierCurve3(a, mid, b);
}

function curvePoints(curve: THREE.QuadraticBezierCurve3, segments: number): Vec3[] {
  return curve.getPoints(segments).map((p) => [p.x, p.y, p.z] as Vec3);
}

function SlabMesh({
  slab,
  node,
  hasErrorOnSlab,
  selected,
  hovered,
  onSelect,
  onHover,
}: {
  slab: K8sSlab;
  node: K8sNodeState | undefined;
  hasErrorOnSlab: boolean;
  selected: boolean;
  hovered: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const isNode = slab.kind === "node";
  const isCp = slab.kind === "control-plane";
  const isEdge = slab.kind === "edge";
  const isUnsched = slab.kind === "unscheduled";
  const unschedulable = node?.unschedulable ?? slab.unschedulable ?? false;
  const ready = node?.ready ?? slab.ready ?? true;

  let fill = C.slab;
  let edge = C.ink;
  if (isCp) {
    fill = C.slabCp;
    edge = C.blueprint;
  } else if (isNode) {
    if (unschedulable) {
      fill = C.slabCordoned;
      edge = C.audit;
    } else if (!ready) {
      fill = C.slabUnsched;
      edge = C.block;
    }
  } else if (isEdge) {
    fill = C.slabEdge;
    edge = C.ink;
  } else if (isUnsched) {
    fill = C.slabUnsched;
    edge = hasErrorOnSlab ? C.block : C.audit;
  }

  const cpuPct =
    node && node.cpuCapacityM > 0 ? clamp01(node.cpuUsedM / node.cpuCapacityM) : 0;
  const memPct =
    node && node.memCapacityMi > 0 ? clamp01(node.memUsedMi / node.memCapacityMi) : 0;

  const totalBarW = Math.max(1.1, slab.w - 0.5);
  const barGap = 0.22;
  const barW = (totalBarW - barGap) / 2;
  const barH = 0.055;
  const barD = 0.14;
  const barY = K8S_PLATFORM_H + barH / 2 + 0.008;
  const barZ = slab.z + slab.d / 2 - 0.16;
  const cpuCenterX = slab.x - (barW + barGap) / 2;
  const memCenterX = slab.x + (barW + barGap) / 2;
  const cpuFillW = Math.max(0.001, barW * cpuPct);
  const memFillW = Math.max(0.001, barW * memPct);

  const stripeCount = Math.max(4, Math.min(8, Math.floor(slab.w / 0.55)));
  const stripeW = (slab.w - 0.32) / stripeCount;

  return (
    <group>
      {isNode && (
        <mesh position={[slab.x, 0.015, slab.z]} visible={selected || hovered}>
          <boxGeometry args={[slab.w + 0.2, 0.03, slab.d + 0.2]} />
          <meshStandardMaterial color={C.ink} transparent opacity={selected ? 0.55 : 0.22} />
        </mesh>
      )}

      <mesh
        position={[slab.x, K8S_PLATFORM_H / 2, slab.z]}
        {...(isNode && node
          ? {
              onClick: (e: { stopPropagation: () => void }) => {
                e.stopPropagation();
                onSelect(node.id);
              },
              onPointerOver: (e: { stopPropagation: () => void }) => {
                e.stopPropagation();
                onHover(node.id);
              },
              onPointerOut: () => onHover(null),
            }
          : {})}
      >
        <boxGeometry args={[slab.w, K8S_PLATFORM_H, slab.d]} />
        <meshStandardMaterial color={fill} roughness={0.92} />
        <Edges color={edge} />
      </mesh>

      {isCp && (
        <mesh position={[slab.x, K8S_PLATFORM_H + 0.012, slab.z - slab.d / 2 + 0.07]}>
          <boxGeometry args={[slab.w - 0.12, 0.024, 0.08]} />
          <meshStandardMaterial color={C.blueprint} roughness={0.8} />
        </mesh>
      )}

      {isEdge && (
        <mesh position={[slab.x, K8S_PLATFORM_H + 0.012, slab.z + slab.d / 2 - 0.07]}>
          <boxGeometry args={[slab.w - 0.12, 0.024, 0.07]} />
          <meshStandardMaterial color={C.generate} roughness={0.85} />
        </mesh>
      )}

      {isNode && unschedulable && (
        <group position={[slab.x - (slab.w - 0.32) / 2, K8S_PLATFORM_H + 0.014, slab.z - slab.d / 2 + 0.12]}>
          {Array.from({ length: stripeCount }, (_, idx) => (
            <mesh key={idx} position={[stripeW * (idx + 0.5), 0, 0]}>
              <boxGeometry args={[stripeW * 0.72, 0.024, 0.11]} />
              <meshStandardMaterial
                color={idx % 2 === 0 ? C.audit : C.ink}
                transparent
                opacity={idx % 2 === 0 ? 0.92 : 0.32}
                roughness={0.85}
              />
            </mesh>
          ))}
        </group>
      )}

      {isNode && (
        <group>
          {/* CPU utilization bar (left front edge) */}
          <mesh position={[cpuCenterX, barY, barZ]}>
            <boxGeometry args={[barW, barH, barD]} />
            <meshStandardMaterial color={C.barTrack} roughness={0.9} />
            <Edges color={C.ink} />
          </mesh>
          <mesh
            position={[cpuCenterX - barW / 2 + cpuFillW / 2, barY + 0.008, barZ]}
            visible={cpuPct > 0.005}
          >
            <boxGeometry args={[cpuFillW, barH, barD - 0.02]} />
            <meshStandardMaterial color={utilColor(cpuPct, C.mutate)} roughness={0.75} />
          </mesh>

          {/* Memory utilization bar (right front edge) */}
          <mesh position={[memCenterX, barY, barZ]}>
            <boxGeometry args={[barW, barH, barD]} />
            <meshStandardMaterial color={C.barTrack} roughness={0.9} />
            <Edges color={C.ink} />
          </mesh>
          <mesh
            position={[memCenterX - barW / 2 + memFillW / 2, barY + 0.008, barZ]}
            visible={memPct > 0.005}
          >
            <boxGeometry args={[memFillW, barH, barD - 0.02]} />
            <meshStandardMaterial color={utilColor(memPct, C.verify)} roughness={0.75} />
          </mesh>
        </group>
      )}
    </group>
  );
}

function ControlPlaneBlock({
  slot,
  selected,
  hovered,
  inTrace,
  isActiveHop,
  reduced,
  onSelect,
  onHover,
}: {
  slot: K8sBlockSlot;
  selected: boolean;
  hovered: boolean;
  inTrace: boolean;
  isActiveHop: boolean;
  reduced: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const body = useRef<THREE.Group>(null);
  const pulseRef = useRef(0);

  const comp =
    slot.component ??
    (slot.id.includes("etcd")
      ? "etcd"
      : slot.id.includes("controller")
        ? "controller"
        : slot.id.includes("scheduler")
          ? "scheduler"
          : "apiserver");

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.2);
    pulseRef.current += dt;
    if (!body.current) return;
    let targetLift = 0;
    if (isActiveHop) {
      targetLift = reduced ? 0.22 : 0.24 + Math.sin(pulseRef.current * 6) * 0.07;
    } else if (inTrace) {
      targetLift = reduced ? 0.1 : 0.12 + Math.sin(pulseRef.current * 3.8) * 0.04;
    }
    const k = reduced ? 1 : 1 - Math.exp(-8 * dt);
    body.current.position.y += (targetLift - body.current.position.y) * k;
  });

  const highlight = isActiveHop ? C.mutate : inTrace ? "#3e6fb8" : C.blueprint;
  const handleClick = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onSelect(slot.id);
  };
  const handleOver = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onHover(slot.id);
  };
  const handleOut = () => onHover(null);

  return (
    <group position={[slot.x, K8S_PLATFORM_H, slot.z]}>
      <mesh position={[0, 0.015, 0]} visible={selected || hovered || isActiveHop}>
        <boxGeometry args={[1.18, 0.03, 1.18]} />
        <meshStandardMaterial
          color={isActiveHop ? C.mutate : C.blueprint}
          transparent
          opacity={selected || isActiveHop ? 0.55 : 0.25}
        />
      </mesh>
      <group ref={body}>
        {comp === "etcd" ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.18, 0]}>
              <cylinderGeometry args={[0.42, 0.42, 0.34, 8]} />
              <meshStandardMaterial color={C.verify} roughness={0.82} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.54, 0]}>
              <cylinderGeometry args={[0.42, 0.42, 0.3, 8]} />
              <meshStandardMaterial color={isActiveHop ? C.mutate : C.verify} roughness={0.82} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : comp === "controller" ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.22, 0]}>
              <boxGeometry args={[0.88, 0.44, 0.78]} />
              <meshStandardMaterial color={C.mutate} roughness={0.84} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0.1, 0.58, -0.06]}>
              <boxGeometry args={[0.5, 0.28, 0.48]} />
              <meshStandardMaterial color={C.blueprint} roughness={0.8} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : comp === "scheduler" ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.36, 0]} rotation={[0, Math.PI / 4, 0]}>
              <cylinderGeometry args={[0.34, 0.52, 0.72, 4]} />
              <meshStandardMaterial color={highlight} roughness={0.82} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.78, 0]}>
              <boxGeometry args={[0.36, 0.12, 0.36]} />
              <meshStandardMaterial color={C.generate} roughness={0.8} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.41, 0]}>
              <boxGeometry args={[0.92, 0.82, 0.82]} />
              <meshStandardMaterial color={highlight} roughness={0.8} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.89, 0]}>
              <boxGeometry args={[0.54, 0.14, 0.54]} />
              <meshStandardMaterial color={C.mutate} roughness={0.75} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        )}
      </group>
    </group>
  );
}

function ResourceBlock({
  slot,
  item,
  revision,
  selected,
  hovered,
  isActiveHop,
  reduced,
  onSelect,
  onHover,
}: {
  slot: K8sBlockSlot;
  item: K8sWorkloadItem | undefined;
  revision: number;
  selected: boolean;
  hovered: boolean;
  isActiveHop: boolean;
  reduced: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const body = useRef<THREE.Group>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const plate = useRef<THREE.Mesh>(null);
  const pendingRing = useRef<THREE.Mesh>(null);
  const wait = useRef(0);
  const clock = useRef(0);

  const kind = item?.kind ?? slot.kind;
  const targetLook = useMemo(() => itemLook(kind, item), [kind, item]);
  const frac = slot.frac ?? 0.5;

  useEffect(() => {
    wait.current = reduced ? 0 : 0.2 + frac * 0.95;
  }, [revision, frac, reduced]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.2);
    clock.current += dt;
    wait.current = Math.max(0, wait.current - dt);
    const settled = wait.current === 0;
    const goal = settled ? targetLook : PENDING_SCAN;
    const extraLift = isActiveHop ? (reduced ? 0.14 : 0.16 + Math.sin(clock.current * 6) * 0.05) : 0;
    const k = reduced ? 1 : 1 - Math.exp(-7 * dt);

    if (body.current) {
      body.current.position.y += (goal.lift + extraLift - body.current.position.y) * k;
    }
    if (mat.current) {
      mat.current.color.lerp(goal.color, k);
      mat.current.opacity += (goal.opacity - mat.current.opacity) * k;
    }
    grow(plate.current, settled && goal.errorPlate ? 1 : 0, k);
    grow(pendingRing.current, settled && goal.pendingHalo ? 1 : 0, k);
  });

  const handleClick = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onSelect(slot.id);
  };
  const handleOver = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onHover(slot.id);
  };
  const handleOut = () => onHover(null);

  const isShield =
    kind === "NetworkPolicy" ||
    kind === "Role" ||
    kind === "ClusterRole" ||
    kind === "RoleBinding" ||
    kind === "ClusterRoleBinding" ||
    kind === "ServiceAccount";
  const isLedger = kind === "ConfigMap" || kind === "Secret";
  const isDeploy = kind === "Deployment" || kind === "ReplicaSet";
  const isPvc = kind === "PersistentVolumeClaim";

  const deployAccent =
    item?.status === "Error"
      ? C.block
      : item?.status === "Pending"
        ? C.audit
        : item?.status === "Healthy"
          ? C.allow
          : C.mutate;

  return (
    <group position={[slot.x, K8S_PLATFORM_H, slot.z]}>
      <mesh position={[0, 0.015, 0]} visible={selected || hovered || isActiveHop}>
        <boxGeometry args={[1.22, 0.03, 1.22]} />
        <meshStandardMaterial
          color={isActiveHop ? C.mutate : C.ink}
          transparent
          opacity={selected || isActiveHop ? 0.58 : 0.25}
        />
      </mesh>

      {/* Red plate beneath ConfigError / Error Pods (matching ClusterScene blocked visual) */}
      <mesh ref={plate} position={[0, 0.78, 0]} scale={0.001} visible={false}>
        <boxGeometry args={[1.08, 0.06, 1.08]} />
        <meshStandardMaterial color={C.block} roughness={0.9} />
        <Edges color={C.ink} />
      </mesh>

      {/* Subtle amber floor ring beneath hovering Pending Pods */}
      <mesh ref={pendingRing} position={[0, 0.025, 0]} scale={0.001} visible={false}>
        <boxGeometry args={[0.96, 0.03, 0.96]} />
        <meshStandardMaterial color={C.audit} transparent opacity={0.5} roughness={0.9} />
      </mesh>

      <group ref={body}>
        {kind === "Pod" ? (
          <mesh
            position={[0, 0.39, 0]}
            onClick={handleClick}
            onPointerOver={handleOver}
            onPointerOut={handleOut}
          >
            <boxGeometry args={[0.78, 0.78, 0.78]} />
            <meshStandardMaterial ref={mat} color={C.pending} roughness={0.85} transparent />
            <Edges color={C.ink} />
          </mesh>
        ) : kind === "Service" ? (
          <mesh
            position={[0, 0.17, 0]}
            onClick={handleClick}
            onPointerOver={handleOver}
            onPointerOut={handleOut}
          >
            <cylinderGeometry args={[0.56, 0.56, 0.34, 6]} />
            <meshStandardMaterial ref={mat} color={C.pending} roughness={0.84} transparent />
            <Edges color={C.ink} />
          </mesh>
        ) : kind === "Ingress" ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            {/* Arch gateway: two pillars + wide top lintel */}
            <mesh position={[0, 0.64, 0]}>
              <boxGeometry args={[1.12, 0.24, 0.46]} />
              <meshStandardMaterial ref={mat} color={C.pending} roughness={0.84} transparent />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[-0.41, 0.26, 0]}>
              <boxGeometry args={[0.26, 0.52, 0.44]} />
              <meshStandardMaterial color={targetLook.color} roughness={0.84} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0.41, 0.26, 0]}>
              <boxGeometry args={[0.26, 0.52, 0.44]} />
              <meshStandardMaterial color={targetLook.color} roughness={0.84} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : isLedger ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.11, 0]}>
              <boxGeometry args={[0.96, 0.22, 0.74]} />
              <meshStandardMaterial ref={mat} color={C.pending} roughness={0.85} transparent />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.235, 0]}>
              <boxGeometry args={[kind === "Secret" ? 0.34 : 0.72, 0.04, kind === "Secret" ? 0.34 : 0.12]} />
              <meshStandardMaterial color={kind === "Secret" ? C.ink : C.slab} roughness={0.8} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : isPvc ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.32, 0]}>
              <cylinderGeometry args={[0.42, 0.42, 0.64, 16]} />
              <meshStandardMaterial ref={mat} color={C.pending} roughness={0.84} transparent />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.65, 0]}>
              <cylinderGeometry args={[0.3, 0.3, 0.04, 16]} />
              <meshStandardMaterial color={C.slab} roughness={0.85} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : isShield ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.045, 0]}>
              <boxGeometry args={[0.84, 0.09, 0.42]} />
              <meshStandardMaterial color={C.slab} roughness={0.9} />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.48, 0]}>
              <boxGeometry args={[0.78, 0.8, 0.16]} />
              <meshStandardMaterial ref={mat} color={C.pending} roughness={0.84} transparent />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.72, 0.095]}>
              <boxGeometry args={[0.46, 0.1, 0.03]} />
              <meshStandardMaterial
                color={kind === "NetworkPolicy" ? C.audit : kind === "ServiceAccount" ? C.mutate : C.slab}
                roughness={0.8}
              />
            </mesh>
          </group>
        ) : isDeploy ? (
          <group onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            <mesh position={[0, 0.13, 0]}>
              <boxGeometry args={[1.04, 0.26, 0.82]} />
              <meshStandardMaterial ref={mat} color={C.pending} roughness={0.85} transparent />
              <Edges color={C.ink} />
            </mesh>
            <mesh position={[0, 0.4, 0]}>
              <boxGeometry args={[0.72, 0.28, 0.56]} />
              <meshStandardMaterial color={deployAccent} roughness={0.82} />
              <Edges color={C.ink} />
            </mesh>
          </group>
        ) : (
          <mesh
            position={[0, 0.25, 0]}
            onClick={handleClick}
            onPointerOver={handleOver}
            onPointerOut={handleOut}
          >
            <boxGeometry args={[0.9, 0.5, 0.72]} />
            <meshStandardMaterial ref={mat} color={C.pending} roughness={0.85} transparent />
            <Edges color={C.ink} />
          </mesh>
        )}
      </group>
    </group>
  );
}

function relationColor(type: K8sRelationType): string {
  switch (type) {
    case "ingress":
      return C.generate;
    case "selector":
      return C.mutate;
    case "mount":
      return C.verify;
    case "rbac":
      return C.generate;
    case "netpol-allow":
      return C.allow;
    case "netpol-block":
      return C.block;
    case "owner":
      return C.ink;
  }
}

function RelationLines({
  state,
  anchors,
  selectedId,
}: {
  state: K8sClusterState;
  anchors: Record<string, Vec3>;
  selectedId: string | null;
}) {
  const lines = useMemo(() => {
    const seen = new Set<string>();
    const out: {
      key: string;
      points: Vec3[];
      color: string;
      emphasized: boolean;
      dashed: boolean;
    }[] = [];

    for (const rel of state.relations) {
      const touchesSelected =
        selectedId !== null && (rel.fromId === selectedId || rel.toId === selectedId);
      const isStaticVisible = rel.type === "ingress" || rel.type === "selector";
      if (!isStaticVisible && !touchesSelected) continue;

      const key = `${rel.type}:${rel.fromId}->${rel.toId}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const from = anchors[rel.fromId];
      const to = anchors[rel.toId];
      if (!from || !to) continue;
      const dx = from[0] - to[0];
      const dz = from[2] - to[2];
      if (dx * dx + dz * dz < 0.01) continue;

      const curve = buildArcCurve(from, to, touchesSelected ? 0.72 : 0.45);
      out.push({
        key,
        points: curvePoints(curve, 16),
        color: relationColor(rel.type),
        emphasized: touchesSelected,
        dashed: rel.type === "netpol-block",
      });
    }
    return out;
  }, [state.relations, anchors, selectedId]);

  return (
    <group>
      {lines.map((ln) => (
        <Line
          key={ln.key}
          points={ln.points}
          color={ln.color}
          lineWidth={ln.emphasized ? 2.2 : 1.15}
          transparent
          opacity={ln.emphasized ? 0.85 : 0.34}
          dashed={ln.dashed}
          dashSize={0.22}
          gapSize={0.14}
        />
      ))}
    </group>
  );
}

interface PreparedHop {
  hop: K8sFlowHop;
  curve: THREE.QuadraticBezierCurve3;
  points: Vec3[];
  peak: Vec3;
  stopPos: Vec3;
  travelDur: number;
  holdDur: number;
  startTime: number;
}

function TraceFlow({
  hops,
  traceRevision,
  activeHopIdx,
  reduced,
  onActiveHopChange,
}: {
  hops: PreparedHop[];
  traceRevision: number;
  activeHopIdx: number | null;
  reduced: boolean;
  onActiveHopChange: (idx: number | null) => void;
}) {
  const packetGroup = useRef<THREE.Group>(null);
  const coreMat = useRef<THREE.MeshStandardMaterial>(null);
  const haloMesh = useRef<THREE.Mesh>(null);
  const haloMat = useRef<THREE.MeshStandardMaterial>(null);
  const elapsed = useRef(0);
  const lastIdx = useRef<number | null>(null);

  const totalDuration = useMemo(() => {
    if (hops.length === 0) return 0;
    const last = hops[hops.length - 1];
    if (!last) return 0;
    return last.startTime + last.travelDur + last.holdDur + TRACE_END_PAUSE;
  }, [hops]);

  const okColor = useMemo(() => new THREE.Color(C.allow), []);
  const blockColor = useMemo(() => new THREE.Color(C.block), []);
  const tmpPos = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    elapsed.current = 0;
    lastIdx.current = null;
    if (hops.length === 0) {
      onActiveHopChange(null);
      return;
    }
    if (reduced) {
      const failIdx = hops.findIndex((h) => h.hop.status !== "ok");
      const targetIdx = failIdx >= 0 ? failIdx : hops.length - 1;
      lastIdx.current = targetIdx;
      onActiveHopChange(targetIdx);
      const chosen = hops[targetIdx];
      if (chosen && packetGroup.current) {
        const pt = chosen.hop.status === "ok" ? chosen.curve.getPoint(1) : new THREE.Vector3(...chosen.stopPos);
        packetGroup.current.position.copy(pt);
        packetGroup.current.visible = true;
        const c = chosen.hop.status === "ok" ? okColor : blockColor;
        if (coreMat.current) {
          coreMat.current.color.copy(c);
          coreMat.current.emissive.copy(c);
        }
        if (haloMat.current) {
          haloMat.current.color.copy(c);
        }
      }
    }
  }, [hops, traceRevision, reduced, onActiveHopChange, okColor, blockColor]);

  useFrame((_, delta) => {
    if (!packetGroup.current) return;
    if (hops.length === 0 || totalDuration <= 0) {
      packetGroup.current.visible = false;
      return;
    }
    if (reduced) {
      packetGroup.current.visible = true;
      return;
    }

    elapsed.current = (elapsed.current + Math.min(delta, 0.1)) % totalDuration;
    const t = elapsed.current;

    let idx = hops.length - 1;
    for (let i = 0; i < hops.length; i++) {
      const h = hops[i];
      if (!h) continue;
      if (t < h.startTime + h.travelDur + h.holdDur) {
        idx = i;
        break;
      }
    }

    if (idx !== lastIdx.current) {
      lastIdx.current = idx;
      onActiveHopChange(idx);
    }

    const current = hops[idx];
    if (!current) return;

    const localT = t - current.startTime;
    const isBlocked = current.hop.status !== "ok";
    const maxCurveT = isBlocked ? 0.84 : 1;
    const u = clamp01(localT / current.travelDur) * maxCurveT;
    const isHolding = isBlocked && localT >= current.travelDur;

    current.curve.getPoint(u, tmpPos);
    packetGroup.current.position.copy(tmpPos);
    packetGroup.current.visible = true;

    const col = isBlocked ? blockColor : okColor;
    if (coreMat.current) {
      coreMat.current.color.copy(col);
      coreMat.current.emissive.copy(col);
      coreMat.current.emissiveIntensity = isHolding ? 1.25 : 0.75;
    }
    if (haloMesh.current && haloMat.current) {
      haloMat.current.color.copy(col);
      const pulse = isHolding
        ? 1.15 + Math.abs(Math.sin(localT * 10)) * 0.75
        : 0.95 + Math.sin(t * 7) * 0.15;
      haloMesh.current.scale.setScalar(pulse);
      haloMat.current.opacity = isHolding ? 0.36 : 0.24;
    }
  });

  if (hops.length === 0) return null;

  return (
    <group>
      {hops.map((h, i) => {
        const isCurrent = activeHopIdx === i;
        const isBlocked = h.hop.status !== "ok";
        return (
          <group key={`${h.hop.from}-${h.hop.to}-${i}`}>
            <Line
              points={h.points}
              color={isBlocked ? C.block : C.allow}
              lineWidth={isCurrent ? 3.5 : 2.3}
              transparent
              opacity={isCurrent ? 0.98 : 0.62}
              dashed={isBlocked}
              dashSize={0.26}
              gapSize={0.14}
            />
            {isBlocked && (
              <group position={h.stopPos}>
                <mesh rotation={[0, 0, Math.PI / 4]}>
                  <boxGeometry args={[0.42, 0.08, 0.08]} />
                  <meshStandardMaterial color={C.block} roughness={0.5} />
                </mesh>
                <mesh rotation={[0, 0, -Math.PI / 4]}>
                  <boxGeometry args={[0.42, 0.08, 0.08]} />
                  <meshStandardMaterial color={C.block} roughness={0.5} />
                </mesh>
              </group>
            )}
          </group>
        );
      })}

      <group ref={packetGroup} visible={false}>
        <mesh>
          <sphereGeometry args={[0.19, 16, 16]} />
          <meshStandardMaterial
            ref={coreMat}
            color={C.allow}
            emissive={C.allow}
            emissiveIntensity={0.75}
            roughness={0.3}
          />
        </mesh>
        <mesh ref={haloMesh}>
          <sphereGeometry args={[0.32, 16, 16]} />
          <meshStandardMaterial ref={haloMat} color={C.allow} transparent opacity={0.25} roughness={0.4} />
        </mesh>
      </group>
    </group>
  );
}

function Rig({
  layout,
  selectedId,
  focusRequest,
  fitRequest,
  reduced,
}: {
  layout: K8sSceneLayout;
  selectedId: string | null;
  focusRequest: number;
  fitRequest: number;
  reduced: boolean;
}) {
  const { camera, size } = useThree();
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const initialized = useRef(false);
  const target = useRef<THREE.Vector3 | null>(null);
  const layoutRef = useRef(layout);
  const selectedRef = useRef(selectedId);

  layoutRef.current = layout;
  selectedRef.current = selectedId;

  const fit = useCallback(() => {
    const cur = layoutRef.current;
    const cx = (cur.minX + cur.maxX) / 2;
    const cz = (cur.minZ + cur.maxZ) / 2;
    const spanX = Math.max(4, cur.maxX - cur.minX);
    const spanZ = Math.max(4, cur.maxZ - cur.minZ);
    camera.position.set(cx + 2.5, 11, cz + 13);
    controls.current?.target.set(cx, 0.6, cz);
    controls.current?.update();
    if (camera instanceof THREE.OrthographicCamera && size.width > 0 && size.height > 0) {
      camera.zoom = Math.min(
        size.width / (spanX + 0.26 * spanZ + 2.4),
        size.height / (0.14 * spanX + 0.64 * spanZ + 4.8),
      );
      camera.updateProjectionMatrix();
    }
    target.current = null;
  }, [camera, size.width, size.height]);

  useEffect(() => {
    if (
      !initialized.current &&
      camera instanceof THREE.OrthographicCamera &&
      size.width > 0 &&
      size.height > 0
    ) {
      initialized.current = true;
      fit();
    }
  }, [camera, size.width, size.height, fit]);

  useEffect(() => {
    if (fitRequest > 0) fit();
  }, [fitRequest, fit]);

  useEffect(() => {
    const id = selectedRef.current;
    if (!focusRequest || !id) return;
    const cur = layoutRef.current;
    const anchor = cur.anchors[id];
    if (anchor) {
      target.current = new THREE.Vector3(anchor[0], 0.6, anchor[2]);
      return;
    }
    const slot =
      cur.slots.find((s) => s.id === id) ?? cur.controlPlaneBlocks.find((s) => s.id === id);
    if (slot) {
      target.current = new THREE.Vector3(slot.x, 0.6, slot.z);
      return;
    }
    const nodeSlab = cur.slabs.find((s) => s.kind === "node" && `node:${s.nodeName}` === id);
    if (nodeSlab) {
      target.current = new THREE.Vector3(nodeSlab.x, 0.6, nodeSlab.z);
    }
  }, [focusRequest]);

  useFrame((_, delta) => {
    if (!target.current || !controls.current) return;
    const k = reduced ? 1 : 1 - Math.exp(-7 * Math.min(delta, 0.1));
    const offset = target.current.clone().sub(controls.current.target).multiplyScalar(k);
    controls.current.target.add(offset);
    camera.position.add(offset);
    controls.current.update();
    if (controls.current.target.distanceTo(target.current) < 0.01) {
      target.current = null;
    }
  });

  return (
    <OrbitControls
      ref={controls}
      enableZoom
      enablePan
      enableDamping
      dampingFactor={0.12}
      minZoom={2}
      maxZoom={250}
      minPolarAngle={0.45}
      maxPolarAngle={1.35}
    />
  );
}

function World({
  state,
  revision,
  selectedId,
  onSelect,
  activeTrace,
  traceRevision,
  focusRequest,
  fitRequest,
  lang,
}: K8sSceneProps) {
  const layout: K8sSceneLayout = useMemo(() => layoutK8sCluster(state), [state]);
  const itemsById = useMemo(() => new Map(state.items.map((item) => [item.id, item])), [state.items]);
  const nodesByName = useMemo(() => new Map(state.nodes.map((node) => [node.name, node])), [state.nodes]);
  const nodesById = useMemo(() => new Map(state.nodes.map((node) => [node.id, node])), [state.nodes]);

  const [hoverId, setHoverId] = useState<string | null>(null);
  const [activeHopIdx, setActiveHopIdx] = useState<number | null>(null);
  const reduced = useMemo(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const scan = useRef<THREE.Mesh>(null);
  const sweep = useRef(2);

  useEffect(() => {
    sweep.current = reduced ? 2 : -0.2 / 1.05;
  }, [revision, reduced]);

  useEffect(() => {
    document.body.style.cursor = hoverId ? "pointer" : "";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hoverId]);

  useFrame((_, delta) => {
    sweep.current += Math.min(delta, 0.2) / 1.05;
    const p = sweep.current;
    if (scan.current) {
      scan.current.visible = p > 0 && p < 1;
      scan.current.position.x =
        layout.minX + (layout.maxX - layout.minX) * Math.min(Math.max(p, 0), 1);
    }
  });

  const preparedHops = useMemo<PreparedHop[]>(() => {
    if (!activeTrace || activeTrace.hops.length === 0) return [];
    const list: PreparedHop[] = [];
    let cursor = 0;
    for (const hop of activeTrace.hops) {
      const from = layout.anchors[hop.from];
      const to = layout.anchors[hop.to];
      if (!from || !to) continue;
      const curve = buildArcCurve(from, to, 1.15);
      const peakVec = curve.getPoint(0.5);
      const stopVec = curve.getPoint(0.84);
      const isBlocked = hop.status !== "ok";
      const travelDur = isBlocked ? HOP_TRAVEL_BLOCKED : HOP_TRAVEL_OK;
      const holdDur = isBlocked ? HOP_BLOCK_HOLD : 0;
      list.push({
        hop,
        curve,
        points: curvePoints(curve, 24),
        peak: [peakVec.x, peakVec.y + 0.42, peakVec.z],
        stopPos: [stopVec.x, stopVec.y, stopVec.z],
        travelDur,
        holdDur,
        startTime: cursor,
      });
      cursor += travelDur + holdDur;
    }
    return list;
  }, [activeTrace, layout.anchors]);

  const traceNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const h of preparedHops) {
      ids.add(h.hop.from);
      ids.add(h.hop.to);
    }
    return ids;
  }, [preparedHops]);

  const activeHop = activeHopIdx !== null ? preparedHops[activeHopIdx] : undefined;
  const activeHopEndpoints = useMemo(() => {
    const set = new Set<string>();
    if (activeHop) {
      set.add(activeHop.hop.from);
      set.add(activeHop.hop.to);
    }
    return set;
  }, [activeHop]);

  const errorSlabIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of layout.slots) {
      const item = itemsById.get(s.id);
      if (item && (item.status === "Error" || item.phase === "ConfigError")) {
        set.add(s.slabId);
      }
    }
    return set;
  }, [layout.slots, itemsById]);

  const slotIds = useMemo(() => new Set(layout.slots.map((s) => s.id)), [layout.slots]);
  const externalAnchor = layout.anchors["external:client"];
  const showExternalMarker =
    externalAnchor !== undefined &&
    !slotIds.has("external:client") &&
    traceNodeIds.has("external:client");

  const describeEntity = useCallback(
    (id: string | null): { position: Vec3; text: string } | null => {
      if (!id) return null;

      const cpSlot = layout.controlPlaneBlocks.find((c) => c.id === id);
      if (cpSlot) {
        return {
          position: [cpSlot.x, K8S_PLATFORM_H + 1.4, cpSlot.z],
          text: `Control Plane · ${cpSlot.label}`,
        };
      }

      const node = nodesById.get(id);
      if (node) {
        const slab = layout.slabs.find((s) => s.kind === "node" && s.nodeName === node.name);
        if (slab) {
          return {
            position: [slab.x, K8S_PLATFORM_H + 1.35, slab.z],
            text: `Node · ${node.name} · CPU ${node.cpuUsedM}/${node.cpuCapacityM}m · RAM ${node.memUsedMi}/${node.memCapacityMi}Mi${node.unschedulable ? " · Cordoned" : ""}`,
          };
        }
      }

      const slot = layout.slots.find((s) => s.id === id);
      const item = itemsById.get(id);
      if (slot && item) {
        const look = itemLook(item.kind, item);
        const topY = K8S_PLATFORM_H + look.lift + blockHeight(item.kind) + 0.52;
        if (item.kind === "Pod") {
          const icon = workloadIcon(item.labels, item.images).icon;
          const phase = item.phase ?? item.status;
          const reason = item.reason ? ` (${item.reason})` : "";
          return {
            position: [slot.x, topY, slot.z],
            text: `${icon} · Pod · ${item.name} · ${phase}${reason}`,
          };
        }
        if (item.kind === "Service") {
          const epCount = item.endpoints?.length ?? 0;
          return {
            position: [slot.x, topY, slot.z],
            text: `Service · ${item.name} · ${epCount} Endpoints`,
          };
        }
        if (item.kind === "Deployment") {
          return {
            position: [slot.x, topY, slot.z],
            text: `Deployment · ${item.name} · ${item.readyReplicas ?? 0}/${item.replicas ?? 0}`,
          };
        }
        return {
          position: [slot.x, topY, slot.z],
          text: `${item.kind} · ${item.name} · ${item.status}`,
        };
      }

      if (id === "external:client" && externalAnchor) {
        return {
          position: [externalAnchor[0], Math.max(externalAnchor[1], K8S_PLATFORM_H) + 0.85, externalAnchor[2]],
          text: lang === "vi" ? "Client bên ngoài" : "External Client",
        };
      }

      return null;
    },
    [layout, nodesById, itemsById, externalAnchor, lang],
  );

  const selectedTag = describeEntity(selectedId);
  const hoverTag = hoverId !== selectedId ? describeEntity(hoverId) : null;

  const cz = (layout.minZ + layout.maxZ) / 2;
  const spanZ = Math.max(4, layout.maxZ - layout.minZ);

  return (
    <>
      <Rig
        layout={layout}
        selectedId={selectedId}
        focusRequest={focusRequest}
        fitRequest={fitRequest}
        reduced={reduced}
      />

      <ambientLight intensity={1.5} />
      <directionalLight position={[6, 13, 8]} intensity={1.6} />

      <Grid
        infiniteGrid
        cellSize={1}
        cellThickness={0.6}
        cellColor={C.line}
        sectionSize={5}
        sectionThickness={1}
        sectionColor={C.section}
        fadeDistance={90}
        fadeStrength={1}
      />

      {/* Slabs */}
      {layout.slabs.map((slab) => {
        const node = slab.nodeName ? nodesByName.get(slab.nodeName) : undefined;
        return (
          <SlabMesh
            key={slab.id}
            slab={slab}
            node={node}
            hasErrorOnSlab={errorSlabIds.has(slab.id)}
            selected={node !== undefined && selectedId === node.id}
            hovered={node !== undefined && hoverId === node.id}
            onSelect={onSelect}
            onHover={setHoverId}
          />
        );
      })}

      {/* Control Plane 4 architectural blocks */}
      {layout.controlPlaneBlocks.map((cp) => (
        <ControlPlaneBlock
          key={cp.id}
          slot={cp}
          selected={selectedId === cp.id}
          hovered={hoverId === cp.id}
          inTrace={traceNodeIds.has(cp.id)}
          isActiveHop={activeHopEndpoints.has(cp.id)}
          reduced={reduced}
          onSelect={onSelect}
          onHover={setHoverId}
        />
      ))}

      {/* Workload & cluster resource blocks */}
      {layout.slots.map((slot) => (
        <ResourceBlock
          key={slot.id}
          slot={slot}
          item={itemsById.get(slot.id)}
          revision={revision}
          selected={selectedId === slot.id}
          hovered={hoverId === slot.id}
          isActiveHop={activeHopEndpoints.has(slot.id)}
          reduced={reduced}
          onSelect={onSelect}
          onHover={setHoverId}
        />
      ))}

      {/* Optional external client marker when referenced by trace but not a layout slot */}
      {showExternalMarker && externalAnchor && (
        <mesh position={[externalAnchor[0], K8S_PLATFORM_H + 0.22, externalAnchor[2]]}>
          <cylinderGeometry args={[0.32, 0.32, 0.24, 8]} />
          <meshStandardMaterial color={C.ink} roughness={0.8} />
          <Edges color={C.slab} />
        </mesh>
      )}

      {/* Static relation arcs (Ingress, Selector, and selected-entity links) */}
      <RelationLines state={state} anchors={layout.anchors} selectedId={selectedId} />

      {/* Animated traffic / reconciliation trace */}
      <TraceFlow
        hops={preparedHops}
        traceRevision={traceRevision}
        activeHopIdx={activeHopIdx}
        reduced={reduced}
        onActiveHopChange={setActiveHopIdx}
      />

      {/* Left-to-right drafting scan plane on revision updates */}
      <mesh ref={scan} position={[0, 1.4, cz]} visible={false}>
        <boxGeometry args={[0.05, 2.8, spanZ + 1.2]} />
        <meshStandardMaterial color={C.ink} transparent opacity={0.14} />
      </mesh>

      {/* Fixed pool: Slab labels (SLAB_TAGS = 16) */}
      {Array.from({ length: SLAB_TAGS }, (_, i) => {
        const slab = layout.slabs[i];
        const node = slab?.nodeName ? nodesByName.get(slab.nodeName) : undefined;
        let text = "";
        if (slab) {
          if (slab.kind === "node" && node) {
            const cpuPct =
              node.cpuCapacityM > 0 ? Math.round((node.cpuUsedM / node.cpuCapacityM) * 100) : 0;
            const memPct =
              node.memCapacityMi > 0 ? Math.round((node.memUsedMi / node.memCapacityMi) * 100) : 0;
            const flags = [
              node.unschedulable ? "Cordoned" : null,
              !node.ready ? "NotReady" : null,
            ]
              .filter(Boolean)
              .join(" · ");
            text = `${slab.label} · CPU ${cpuPct}% · RAM ${memPct}%${flags ? ` · ${flags}` : ""}`;
          } else {
            text = slab.label;
          }
        }
        return (
          <Tag
            key={`slab-${i}`}
            position={slab ? [slab.x, 0.12, slab.z + slab.d / 2 + 0.56] : [0, 0, 0]}
            hidden={!slab}
            strong
          >
            {text}
          </Tag>
        );
      })}

      {/* Fixed pool: Control Plane labels (CP_TAGS = 4) */}
      {Array.from({ length: CP_TAGS }, (_, i) => {
        const cp = layout.controlPlaneBlocks[i];
        const hidden = !cp || cp.id === selectedId || cp.id === hoverId;
        return (
          <Tag
            key={`cp-${i}`}
            position={cp ? [cp.x, K8S_PLATFORM_H + 1.15, cp.z] : [0, 0, 0]}
            hidden={hidden}
          >
            {cp?.label ?? ""}
          </Tag>
        );
      })}

      {/* Fixed pool: Resource block badges (BLOCK_TAGS = 36) */}
      {Array.from({ length: BLOCK_TAGS }, (_, i) => {
        const slot = layout.slots[i];
        const item = slot ? itemsById.get(slot.id) : undefined;
        const hidden = !slot || slot.id === selectedId || slot.id === hoverId;
        const look = slot ? itemLook(item?.kind ?? slot.kind, item) : null;
        const yPos =
          slot && look
            ? K8S_PLATFORM_H + look.lift + blockHeight(item?.kind ?? slot.kind) + 0.28
            : 0;
        return (
          <Tag key={`blk-${i}`} position={slot ? [slot.x, yPos, slot.z] : [0, 0, 0]} hidden={hidden}>
            {slot ? shortBlockTag(slot, item) : ""}
          </Tag>
        );
      })}

      {/* Fixed singletons: Selected, Hover, and active Trace hop tags */}
      <Tag position={selectedTag?.position ?? [0, 0, 0]} hidden={!selectedTag} strong>
        {selectedTag?.text ?? ""}
      </Tag>
      <Tag position={hoverTag?.position ?? [0, 0, 0]} hidden={!hoverTag}>
        {hoverTag?.text ?? ""}
      </Tag>
      <Tag
        position={activeHop?.peak ?? [0, 0, 0]}
        hidden={!activeHop}
        {...(activeHop ? { accent: activeHop.hop.status === "ok" ? "ok" : "blocked" } : {})}
      >
        {activeHop && activeHopIdx !== null
          ? `${activeHopIdx + 1}/${preparedHops.length} · ${activeHop.hop.label[lang]}`
          : ""}
      </Tag>
    </>
  );
}

export default function K8sScene(props: K8sSceneProps) {
  const [ready, setReady] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={wrap}
      className="relative h-full w-full overflow-hidden"
      data-scene-ready={ready ? "" : undefined}
    >
      <Canvas dpr={[1, 2]} gl={{ antialias: true, alpha: true }} onCreated={() => setReady(true)}>
        <OrthographicCamera makeDefault position={[2.5, 11, 13]} near={-100} far={200} />
        <TagPortal.Provider value={wrap as RefObject<HTMLElement>}>
          <World {...props} />
        </TagPortal.Provider>
      </Canvas>
    </div>
  );
}
