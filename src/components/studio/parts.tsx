import { Component, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Action, Outcome, RuleStatus, RuleType } from "@/lib/kyverno/types";
import type { DictKey } from "@/lib/i18n";

/** True when the browser can create a WebGL context at all. */
export function webglSupported(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Catches a scene that fails at runtime (e.g. WebGL context lost) so the list stays usable. */
export class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    // The fallback below explains the state; nothing is transmitted anywhere.
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function Segmented<V extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: V;
  options: { value: V; label: string }[];
  onChange: (v: V) => void;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("inline-flex rounded-md border border-border/70 bg-secondary/80 p-0.5", className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex-1 cursor-pointer whitespace-nowrap rounded-sm px-2.5 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            o.value === value ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Panel({
  title,
  actions,
  children,
  className,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-lg border bg-card shadow-[0_1px_2px_oklch(0.24_0.035_258/0.04)]",
        className,
      )}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b px-3.5 py-2.5">
        <h2 className="truncate text-[13px] font-semibold tracking-tight text-foreground">{title}</h2>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export const TYPE_LABEL: Record<RuleType, { text: string; label: string }> = {
  validate: { text: "text-foreground", label: "Validate" },
  mutate: { text: "text-mutate", label: "Mutate" },
  generate: { text: "text-generate", label: "Generate" },
  verifyImages: { text: "text-verify", label: "VerifyImages" },
};

export const ACTION_LABEL: Record<Action, string> = { Enforce: "Enforce / Deny", Audit: "Audit", Warn: "Warn" };

/** Ordered from most to least severe; lists and the score bar follow this order. */
export const OUTCOMES: Outcome[] = ["blocked", "audited", "warned", "unknown", "passed", "unmatched"];

export const OUTCOME_META: Record<Outcome, { dot: string; badge: string; text: string; label: DictKey; exp: DictKey }> = {
  blocked: { dot: "bg-block", badge: "bg-block/12 text-block", text: "text-block", label: "out_blocked", exp: "exp_blocked" },
  audited: { dot: "bg-audit", badge: "bg-audit/20 text-audit-ink", text: "text-audit-ink", label: "out_audited", exp: "exp_audited" },
  warned: { dot: "bg-warn", badge: "bg-warn/25 text-audit-ink", text: "text-audit-ink", label: "out_warned", exp: "exp_warned" },
  unknown: { dot: "bg-unknown", badge: "bg-unknown/20 text-foreground", text: "text-foreground", label: "out_unknown", exp: "exp_unknown" },
  passed: { dot: "bg-allow", badge: "bg-allow/12 text-allow", text: "text-allow", label: "out_passed", exp: "exp_passed" },
  unmatched: { dot: "bg-idle", badge: "bg-muted text-muted-foreground", text: "text-muted-foreground", label: "out_unmatched", exp: "exp_unmatched" },
};

export const STATUS_META: Record<RuleStatus, { badge: string; label: DictKey }> = {
  pass: { badge: "bg-allow/12 text-allow", label: "st_pass" },
  fail: { badge: "bg-block/12 text-block", label: "st_fail" },
  mutated: { badge: "bg-mutate/12 text-mutate", label: "st_mutated" },
  generated: { badge: "bg-generate/12 text-generate", label: "st_generated" },
  error: { badge: "bg-unknown/20 text-foreground", label: "st_error" },
};
