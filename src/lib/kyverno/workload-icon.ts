/** Identity is only a hint from manifest metadata; it is not proof of the running service. */
export type WorkloadIcon = "postgresql" | "redis" | "nginx" | "grafana" | "generic";
const names: Record<string, WorkloadIcon> = {
  postgres: "postgresql", postgresql: "postgresql", redis: "redis", nginx: "nginx", grafana: "grafana",
};
const detect = (s: string): WorkloadIcon | null => names[s.toLowerCase()] ?? null;

export function workloadIcon(labels: Record<string, string>, images: string[]): { icon: WorkloadIcon; evidence: string } {
  const label = labels["app.kubernetes.io/name"];
  const labelMatch = label ? detect(label) : null;
  const imageMatches = images.map((image) => {
    const name = image.split("@")[0].split("/").pop()?.split(":")[0] ?? "";
    return detect(name);
  });
  const imageKinds = new Set(imageMatches.filter((x): x is WorkloadIcon => x !== null));
  if (imageKinds.size > 1 || (labelMatch && [...imageKinds].some((x) => x !== labelMatch))) {
    return { icon: "generic", evidence: "ambiguous" };
  }
  if (labelMatch) return { icon: labelMatch, evidence: `app.kubernetes.io/name=${label}` };
  // Unrecognized sidecars make a multi-container workload ambiguous rather than guess.
  if (images.length && imageMatches.every(Boolean) && imageKinds.size === 1) {
    return { icon: [...imageKinds][0], evidence: `image: ${images.join(", ")}` };
  }
  return { icon: "generic", evidence: "unknown" };
}
