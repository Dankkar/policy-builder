import type {
  K8sBlockSlot,
  K8sClusterState,
  K8sEventComponent,
  K8sSceneLayout,
  K8sSlab,
  K8sWorkloadItem,
  L,
  Vec3,
} from "./types";

export const K8S_PLATFORM_H = 0.3;

const CELL_X = 1.55;
const CELL_Z = 1.55;
const PAD_X = 0.9;
const PAD_Z = 0.9;
const NODE_BAR_PAD_Z = 0.45;
const COL_GAP = 1.4;
const ROW_GAP = 1.55;

const l = (vi: string, en: string): L => ({ vi, en });

const CP_DEFS: { id: string; label: string; component: K8sEventComponent }[] = [
  { id: "cp:apiserver", label: "API Server", component: "apiserver" },
  { id: "cp:etcd", label: "etcd", component: "etcd" },
  { id: "cp:controller", label: "Controller", component: "controller" },
  { id: "cp:scheduler", label: "Scheduler", component: "scheduler" },
];

const EDGE_KINDS = new Set(["Ingress", "Service"]);
const OMITTED_SLOT_KINDS = new Set(["ReplicaSet", "Namespace"]);

interface BuiltSlab {
  slab: K8sSlab;
  slots: K8sBlockSlot[];
  isControlPlane?: boolean;
}

function blockAnchorY(kind: string): number {
  switch (kind) {
    case "Pod":
      return K8S_PLATFORM_H + 0.65;
    case "Ingress":
    case "Service":
      return K8S_PLATFORM_H + 0.5;
    case "ControlPlane":
      return K8S_PLATFORM_H + 0.62;
    default:
      return K8S_PLATFORM_H + 0.52;
  }
}

function blockDims(kind: string): { w: number; h: number; d: number } {
  switch (kind) {
    case "Pod":
      return { w: 0.78, h: 0.78, d: 0.78 };
    case "Service":
      return { w: 0.96, h: 0.34, d: 0.96 };
    case "Ingress":
      return { w: 1.08, h: 0.62, d: 0.72 };
    case "ConfigMap":
    case "Secret":
      return { w: 0.92, h: 0.28, d: 0.74 };
    case "PersistentVolumeClaim":
      return { w: 0.74, h: 0.64, d: 0.74 };
    case "ControlPlane":
      return { w: 1.05, h: 0.68, d: 0.92 };
    default:
      return { w: 0.88, h: 0.6, d: 0.72 };
  }
}

function placeGridSlots(
  items: K8sWorkloadItem[],
  slabId: string,
  cols: number,
  slabD: number,
  extraFrontZ = 0,
): K8sBlockSlot[] {
  const usableD = slabD - extraFrontZ;
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const gridW = cols * CELL_X;
  const gridD = rows * CELL_Z;
  const startX = -gridW / 2 + CELL_X / 2;
  const startZ = -slabD / 2 + (usableD - gridD) / 2 + CELL_Z / 2;

  return items.map((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const dims = blockDims(item.kind);
    return {
      id: item.id,
      slabId,
      label: item.name,
      kind: item.kind,
      x: startX + col * CELL_X,
      y: K8S_PLATFORM_H,
      z: startZ + row * CELL_Z,
      w: dims.w,
      h: dims.h,
      d: dims.d,
      frac: 0,
    };
  });
}

function layoutRow(rowSlabs: BuiltSlab[], rowTopZ: number): number {
  if (rowSlabs.length === 0) return rowTopZ;
  const totalW =
    rowSlabs.reduce((sum, entry) => sum + entry.slab.w, 0) + COL_GAP * Math.max(0, rowSlabs.length - 1);
  const maxD = Math.max(...rowSlabs.map((entry) => entry.slab.d));
  let cursorX = -totalW / 2;

  for (const entry of rowSlabs) {
    const cx = cursorX + entry.slab.w / 2;
    const cz = rowTopZ + maxD / 2;
    entry.slab.x = cx;
    entry.slab.z = cz;
    for (const slot of entry.slots) {
      slot.x += cx;
      slot.z += cz;
    }
    cursorX += entry.slab.w + COL_GAP;
  }

  return rowTopZ + maxD;
}

/**
 * Pure 3D layout for Kubernetes cluster topology:
 * - Back row: Control Plane (back-left) + Edge & Services (back-right)
 * - Middle row(s): Worker Nodes holding scheduled Pods (with front margin for CPU/RAM bars)
 * - Front/side row: Pending/Error Pods + Cluster Config & Security resources
 */
export function layoutK8sCluster(state: K8sClusterState): K8sSceneLayout {
  const slabs: K8sSlab[] = [];
  const controlPlaneBlocks: K8sBlockSlot[] = [];
  const slots: K8sBlockSlot[] = [];
  const anchors: Record<string, Vec3> = {};

  // ---------- 1. Control Plane slab (back-left) ----------
  const cpW = CP_DEFS.length * CELL_X + PAD_X;
  const cpD = CELL_Z + PAD_Z;
  const cpGridStartX = -(CP_DEFS.length * CELL_X) / 2 + CELL_X / 2;
  const cpDims = blockDims("ControlPlane");
  const cpSlots: K8sBlockSlot[] = CP_DEFS.map((def, idx) => ({
    id: def.id,
    slabId: "slab:control-plane",
    label: def.label,
    kind: "ControlPlane",
    x: cpGridStartX + idx * CELL_X,
    y: K8S_PLATFORM_H,
    z: 0,
    w: cpDims.w,
    h: cpDims.h,
    d: cpDims.d,
    frac: 0,
    component: def.component,
  }));
  const cpBuilt: BuiltSlab = {
    slab: {
      id: "slab:control-plane",
      kind: "control-plane",
      label: "Control Plane",
      subtitle: l("API Server · etcd · Controller · Scheduler", "API Server · etcd · Controller · Scheduler"),
      x: 0,
      z: 0,
      w: cpW,
      d: cpD,
    },
    slots: cpSlots,
    isControlPlane: true,
  };

  // ---------- 2. Edge / Network slab (back-right) ----------
  const edgeItems = state.items
    .filter((i) => EDGE_KINDS.has(i.kind))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "Ingress" ? -1 : 1));

  const backRow: BuiltSlab[] = [cpBuilt];
  if (edgeItems.length > 0) {
    const edgeCols = Math.min(3, Math.max(2, edgeItems.length));
    const edgeRows = Math.max(1, Math.ceil(edgeItems.length / edgeCols));
    const edgeW = edgeCols * CELL_X + PAD_X;
    const edgeD = Math.max(cpD, edgeRows * CELL_Z + PAD_Z);
    const edgeSlabId = "slab:edge";
    backRow.push({
      slab: {
        id: edgeSlabId,
        kind: "edge",
        label: "Edge & Services",
        subtitle: l("Ingress & Service", "Ingress & Service"),
        x: 0,
        z: 0,
        w: edgeW,
        d: edgeD,
      },
      slots: placeGridSlots(edgeItems, edgeSlabId, edgeCols, edgeD),
    });
  }

  let currentZ = -4.2;
  const backBottomZ = layoutRow(backRow, currentZ);
  currentZ = backBottomZ + ROW_GAP;

  // ---------- 3. Worker Node slabs (main middle row) ----------
  const nodeBuiltList: BuiltSlab[] = state.nodes.map((node) => {
    const nodePods = state.items.filter((i) => i.kind === "Pod" && i.nodeName === node.name);
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(Math.max(1, nodePods.length)))));
    const rows = Math.max(1, Math.ceil(nodePods.length / cols));
    const w = cols * CELL_X + PAD_X;
    const d = rows * CELL_Z + PAD_Z + NODE_BAR_PAD_Z;
    const slabId = `slab:node:${node.name}`;
    const subtitle = !node.ready
      ? l("NotReady · Ngắt kết nối", "NotReady · Unavailable")
      : node.unschedulable
        ? l("Cordoned · Không nhận Pod mới", "Cordoned · Unschedulable")
        : l(
            `Sẵn sàng · ${node.cpuUsedM}/${node.cpuCapacityM}m · ${node.memUsedMi}/${node.memCapacityMi}Mi`,
            `Ready · ${node.cpuUsedM}/${node.cpuCapacityM}m · ${node.memUsedMi}/${node.memCapacityMi}Mi`,
          );

    return {
      slab: {
        id: slabId,
        kind: "node",
        label: node.name,
        subtitle,
        x: 0,
        z: 0,
        w,
        d,
        nodeName: node.name,
        unschedulable: node.unschedulable,
        ready: node.ready,
      },
      slots: placeGridSlots(nodePods, slabId, cols, d, NODE_BAR_PAD_Z),
    };
  });

  const nodesPerRow = nodeBuiltList.length > 3 ? Math.ceil(nodeBuiltList.length / 2) : Math.max(1, nodeBuiltList.length);
  for (let i = 0; i < nodeBuiltList.length; i += nodesPerRow) {
    const chunk = nodeBuiltList.slice(i, i + nodesPerRow);
    const bottomZ = layoutRow(chunk, currentZ);
    currentZ = bottomZ + ROW_GAP;
  }

  // ---------- 4. Unscheduled Pods + Cluster Config & Security slabs ----------
  const unscheduledPods = state.items.filter((i) => i.kind === "Pod" && !i.nodeName);
  const clusterItems = state.items.filter(
    (i) => i.kind !== "Pod" && !EDGE_KINDS.has(i.kind) && !OMITTED_SLOT_KINDS.has(i.kind),
  );

  const bottomRow: BuiltSlab[] = [];
  if (unscheduledPods.length > 0) {
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(unscheduledPods.length))));
    const rows = Math.max(1, Math.ceil(unscheduledPods.length / cols));
    const w = cols * CELL_X + PAD_X;
    const d = rows * CELL_Z + PAD_Z;
    const slabId = "slab:unscheduled";
    bottomRow.push({
      slab: {
        id: slabId,
        kind: "unscheduled",
        label: "Pending / Error",
        subtitle: l("Pod chưa lập lịch hoặc lỗi cấu hình", "Unscheduled or errored Pods"),
        x: 0,
        z: 0,
        w,
        d,
      },
      slots: placeGridSlots(unscheduledPods, slabId, cols, d),
    });
  }

  if (clusterItems.length > 0) {
    const cols = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(clusterItems.length * 1.4))));
    const rows = Math.max(1, Math.ceil(clusterItems.length / cols));
    const w = cols * CELL_X + PAD_X;
    const d = rows * CELL_Z + PAD_Z;
    const slabId = "slab:cluster";
    bottomRow.push({
      slab: {
        id: slabId,
        kind: "cluster",
        label: "Config & Security",
        subtitle: l("Deployment · Config · PVC · Policy · RBAC", "Deployment · Config · PVC · Policy · RBAC"),
        x: 0,
        z: 0,
        w,
        d,
      },
      slots: placeGridSlots(clusterItems, slabId, cols, d),
    });
  }

  if (bottomRow.length > 0) {
    layoutRow(bottomRow, currentZ);
  }

  // ---------- 5. Collect slabs, blocks, and anchors ----------
  const allBuilt = [...backRow, ...nodeBuiltList, ...bottomRow];
  for (const entry of allBuilt) {
    slabs.push(entry.slab);
    if (entry.slab.kind === "node" && entry.slab.nodeName) {
      anchors[`node:${entry.slab.nodeName}`] = [entry.slab.x, K8S_PLATFORM_H + 0.45, entry.slab.z];
    }
    if (entry.isControlPlane) {
      for (const b of entry.slots) {
        controlPlaneBlocks.push(b);
        anchors[b.id] = [b.x, blockAnchorY(b.kind), b.z];
      }
    } else {
      for (const s of entry.slots) {
        slots.push(s);
        anchors[s.id] = [s.x, blockAnchorY(s.kind), s.z];
      }
    }
  }

  // External client anchor sits cleanly behind the top row so both kubectl apply and HTTP traces arc downward.
  const backMinZ = Math.min(...backRow.map((b) => b.slab.z - b.slab.d / 2));
  const apiserverAnchor = anchors["cp:apiserver"] ?? [0, K8S_PLATFORM_H + 0.62, backMinZ];
  anchors["external:client"] = [apiserverAnchor[0], K8S_PLATFORM_H + 0.65, backMinZ - 1.45];

  // Guarantee every K8sWorkloadItem (including omitted ReplicaSets and Namespaces) has a valid 3D anchor.
  const controllerAnchor: Vec3 = anchors["cp:controller"] ?? [0, K8S_PLATFORM_H + 0.62, 0];
  const apiAnchor: Vec3 = anchors["cp:apiserver"] ?? [0, K8S_PLATFORM_H + 0.62, 0];

  for (const item of state.items) {
    if (anchors[item.id]) continue;
    if (item.kind === "ReplicaSet") {
      const deployOwner = item.owners.find((o) => o.kind === "Deployment");
      const deployAnchor = deployOwner ? anchors[`Deployment:${item.namespace}:${deployOwner.name}`] : undefined;
      const firstChildPod = state.items.find(
        (p) =>
          p.kind === "Pod" &&
          p.namespace === item.namespace &&
          p.owners.some((o) => o.kind === "ReplicaSet" && o.name === item.name),
      );
      const podAnchor = firstChildPod ? anchors[firstChildPod.id] : undefined;
      anchors[item.id] = deployAnchor ?? podAnchor ?? controllerAnchor;
    } else if (item.kind === "Namespace") {
      anchors[item.id] = apiAnchor;
    } else {
      anchors[item.id] = apiAnchor;
    }
  }

  // ---------- 6. Bounds and normalized scan fractions ----------
  const minX = slabs.length ? Math.min(...slabs.map((s) => s.x - s.w / 2)) : -3;
  const maxX = slabs.length ? Math.max(...slabs.map((s) => s.x + s.w / 2)) : 3;
  const minZ = slabs.length ? Math.min(...slabs.map((s) => s.z - s.d / 2)) : -3;
  const maxZ = slabs.length ? Math.max(...slabs.map((s) => s.z + s.d / 2)) : 3;
  const spanX = Math.max(maxX - minX, 0.001);

  for (const b of controlPlaneBlocks) {
    b.frac = Math.max(0, Math.min(1, (b.x - minX) / spanX));
  }
  for (const s of slots) {
    s.frac = Math.max(0, Math.min(1, (s.x - minX) / spanX));
  }

  return {
    slabs,
    controlPlaneBlocks,
    slots,
    anchors,
    minX,
    maxX,
    minZ,
    maxZ,
  };
}
