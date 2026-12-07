import type { GenItem, ResourceResult } from "./types";

export const CELL = 1.5;
export const PLATFORM_H = 0.3;
const PAD = 0.7;
const GAP = 1.3;

export interface Slot {
  id: string;
  x: number;
  z: number;
  /** 0-1 position along the cluster's width; drives when the scan reaches it. */
  frac: number;
}

export interface Platform {
  name: string;
  x: number;
  z: number;
  w: number;
  d: number;
  slots: Slot[];
  generated: (GenItem & { x: number; z: number })[];
}

export interface ClusterLayout {
  platforms: Platform[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** One platform per namespace, resources on a grid; pure so the scene only draws it. */
export function layoutCluster(resources: ResourceResult[], groupBy: "namespace" | "node" = "namespace"): ClusterLayout {
  const groups = new Map<string, ResourceResult[]>();
  for (const r of resources) {
    const home = groupBy === "node"
      ? (r.kind === "Pod" ? r.nodeName || "__unscheduled__" : "__nonpod__")
      : (r.kind === "Namespace" ? r.name : r.namespace || "__cluster__");
    const group = groups.get(home) ?? [];
    group.push(r);
    groups.set(home, group);
  }
  const perRow = groups.size > 4 ? Math.ceil(groups.size / 2) : groups.size;
  const platforms: Platform[] = [];
  let x = 0;
  let z = 0;
  let rowDepth = 0;
  let i = 0;
  for (const [name, members] of groups) {
    if (i > 0 && i % perRow === 0) {
      x = 0;
      z += rowDepth + GAP;
      rowDepth = 0;
    }
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(members.length))));
    const rows = Math.ceil(members.length / cols);
    const generated = members.flatMap((m) => m.generated).slice(0, 4);
    const back = generated.length ? 1.1 : 0;
    const w = cols * CELL + PAD;
    const d = rows * CELL + PAD + back;
    const cx = x + w / 2;
    const cz = z + d / 2;
    platforms.push({
      name,
      x: cx,
      z: cz,
      w,
      d,
      slots: members.map((m, k) => ({
        id: m.id,
        x: cx - w / 2 + PAD / 2 + CELL / 2 + (k % cols) * CELL,
        z: cz - d / 2 + back + PAD / 2 + CELL / 2 + Math.floor(k / cols) * CELL,
        frac: 0,
      })),
      generated: generated.map((g, k) => ({
        ...g,
        x: cx - w / 2 + PAD / 2 + 0.45 + k * (w - PAD - 0.9) / Math.max(generated.length - 1, 1),
        z: cz - d / 2 + 0.55,
      })),
    });
    x += w + GAP;
    rowDepth = Math.max(rowDepth, d);
    i += 1;
  }
  const minX = Math.min(0, ...platforms.map((p) => p.x - p.w / 2));
  const maxX = Math.max(1, ...platforms.map((p) => p.x + p.w / 2));
  const minZ = Math.min(0, ...platforms.map((p) => p.z - p.d / 2));
  const maxZ = Math.max(1, ...platforms.map((p) => p.z + p.d / 2));
  for (const p of platforms) for (const s of p.slots) s.frac = (s.x - minX) / (maxX - minX);
  return { platforms, minX, maxX, minZ, maxZ };
}
