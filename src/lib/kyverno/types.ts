export type Lang = "vi" | "en";
export type Mode = "learn" | "expert";
export type L = Record<Lang, string>;
export type RuleType = "validate" | "mutate" | "generate" | "verifyImages";
/** What happens to a violating request: rejected, admitted and reported, or admitted with a warning. */
export type Action = "Enforce" | "Audit" | "Warn";
export type RuleStatus = "pass" | "fail" | "mutated" | "generated" | "error";
export type Outcome = "blocked" | "audited" | "warned" | "passed" | "unknown" | "unmatched";
export type Obj = Record<string, unknown>;

export interface GenItem {
  kind: string;
  name: string;
}

export interface RuleResult {
  policy: string;
  rule: string;
  type: RuleType;
  action: Action;
  status: RuleStatus;
  message: L;
  changes: string[];
}

export interface ResourceResult {
  id: string;
  kind: string;
  name: string;
  /** Empty for cluster-scoped resources. */
  namespace: string;
  outcome: Outcome;
  /** Verdict from the rules that were simulated; the known part when some matched rule errored. */
  knownOutcome: Outcome;
  /** Matching rules that could not be simulated (status "error"). */
  unevaluated: number;
  mutated: boolean;
  generated: GenItem[];
  results: RuleResult[];
  images: string[];
  nodeName?: string;
  /** True when a controller's pod template was evaluated in place of a live Pod. */
  viaTemplate: boolean;
  /** True for a Pod whose spec.nodeName does not match any Node in the input. */
  nodeMissing: boolean;
  labels?: Record<string, string>;
  owners?: { kind: string; name: string }[];
  /** Simulated YAML before/after mutation; set only when a mutate rule changed the object. Secret values are redacted. */
  beforeYaml?: string;
  afterYaml?: string;
}

export interface PolicyInfo {
  name: string;
  kind: string;
  rules: number;
  actions: Action[];
  types: RuleType[];
}

export interface Score {
  total: number;
  inScope: number;
  passed: number;
  blocked: number;
  audited: number;
  warned: number;
  unknown: number;
  /** 0-100, or null when no resource is in the policy's scope. */
  value: number | null;
}

export interface Evaluation {
  resources: ResourceResult[];
  policies: PolicyInfo[];
  warnings: L[];
  score: Score;
  /** True when every policy document was understood and every matching rule was simulated. */
  complete: boolean;
  /** Total matching rules across resources that were not simulated. */
  unevaluatedRules: number;
}

export type Source = "policy" | "resources" | "context";

export interface EngineError {
  source: Source;
  message: L;
  line?: number;
}

export type EngineOutput = { ok: true; evaluation: Evaluation } | { ok: false; errors: EngineError[] };

export interface EngineInput {
  policy: string;
  resources: string;
  context: string;
}
