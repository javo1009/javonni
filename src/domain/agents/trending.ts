import * as z from "zod";

// GitHub "trending this week" helpers (search API). Pure: no fetch here.

export type TrendingRepo = {
  fullName: string;
  url: string;
  stars: number;
  description: string | null;
  language: string | null;
  defaultBranch: string;
  fork?: boolean;
  archived?: boolean;
  disabled?: boolean;
  topics?: string[];
};

export type SelectionPolicy = {
  minStars: number;
  excludeForks: boolean;
  excludeArchived: boolean;
  requireDescription: boolean;
  excludeAwesomeLists: boolean;
  /** Optional case-insensitive language allow-list. Null means any language is allowed. */
  allowedLanguages: string[] | null;
  /** Optional case-insensitive topic deny-list. */
  deniedTopics: string[];
  /** Optional minimum README length in trimmed characters (applied after fetching README). */
  minReadmeChars: number;
};

export const DEFAULT_SELECTION_POLICY: SelectionPolicy = {
  minStars: 25,
  excludeForks: true,
  excludeArchived: true,
  requireDescription: true,
  excludeAwesomeLists: true,
  allowedLanguages: null,
  deniedTopics: [],
  minReadmeChars: 0,
};

export const DEFAULT_ADOPT_COOLDOWN_MS = 10 * 60 * 1000;

export type RejectionCode =
  | "disabled"
  | "fork"
  | "archived"
  | "min-stars"
  | "missing-description"
  | "list-repo"
  | "language-not-allowed"
  | "denied-topic"
  | "already-adopted"
  | "readme-too-short";

export type RejectedCandidate = {
  repo: TrendingRepo;
  code: RejectionCode;
  reason: string;
};

export type CandidateDecision =
  | { repo: TrendingRepo; outcome: "chosen" | "eligible" }
  | { repo: TrendingRepo; outcome: "rejected"; code: RejectionCode; reason: string };

export type PickRepoResult = {
  chosen: TrendingRepo | null;
  eligible: TrendingRepo[];
  rejected: RejectedCandidate[];
  decisions: CandidateDecision[];
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** YYYY-MM-DD (UTC) of the day 7 days before `now`. */
export function weekWindowStart(now: Date): string {
  return new Date(now.getTime() - WEEK_MS).toISOString().slice(0, 10);
}

export function buildSearchUrl(
  now: Date,
  perPage = 30,
  policy: Partial<SelectionPolicy> = {},
): string {
  const n = Number.isFinite(perPage) ? Math.min(100, Math.max(1, Math.floor(perPage))) : 30;
  const qualifiers = [`created:>${weekWindowStart(now)}`];
  if (policy.excludeForks ?? DEFAULT_SELECTION_POLICY.excludeForks) qualifiers.push("fork:false");
  if (policy.excludeArchived ?? DEFAULT_SELECTION_POLICY.excludeArchived) {
    qualifiers.push("archived:false");
  }
  const q = encodeURIComponent(qualifiers.join(" "));
  return `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=${n}`;
}

const ItemSchema = z.object({
  full_name: z.string().min(1),
  html_url: z.string().min(1),
  stargazers_count: z.number(),
  description: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
  default_branch: z.string().min(1).optional(),
  archived: z.boolean().optional(),
  disabled: z.boolean().optional(),
  fork: z.boolean().optional(),
  topics: z.array(z.string()).optional(),
});
const ResponseSchema = z.object({ items: z.array(ItemSchema) });

/**
 * Validate a GitHub search payload. Keeps fork/archived/disabled flags so pickRepo
 * can report explicit rejection reasons for every candidate.
 */
export function parseSearchResponse(json: unknown): TrendingRepo[] {
  const parsed = ResponseSchema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first && first.path.length > 0 ? ` at ${first.path.join(".")}` : "";
    throw new Error(
      `Unexpected GitHub search response${where}: ${first?.message ?? "invalid payload"}`,
    );
  }
  return parsed.data.items.map((i) => ({
    fullName: i.full_name,
    url: i.html_url,
    stars: i.stargazers_count,
    description: i.description ?? null,
    language: i.language ?? null,
    defaultBranch: i.default_branch ?? "main",
    fork: Boolean(i.fork),
    archived: Boolean(i.archived),
    disabled: Boolean(i.disabled),
    topics: i.topics ?? [],
  }));
}

const LIST_REPO_NAME_PATTERNS = [
  /^awesome(?:[-_.]|$)|[-_.]awesome$/i,
  /^(?:curated-)?list-of-/i,
  /[-_.](?:cheatsheet|cheat-sheet|reading-list|bookmarks)s?$/i,
];

const LIST_TOPIC_RE = /^(?:awesome|awesome-list|awesome-lists|curated-list)$/i;

const LIST_DESCRIPTION_PATTERNS = [
  /\b(?:curated|awesome)\s+(?:list|collection|directory|index|resources|links)\b/i,
  /^(?:a\s+|an\s+|the\s+)?(?:curated\s+|comprehensive\s+|ultimate\s+)?(?:list|collection|compilation|directory|index|catalog(?:ue)?)\s+of\b/i,
  /\bcollection of (?:awesome|useful|free|public|curated|links|resources|prompts|papers|books|courses|tutorials|cheatsheets|interviews)\b/i,
];

/** True when a repo looks like an awesome-list or curated link/resource collection. */
export function isListOrCollectionRepo(
  repo: Pick<TrendingRepo, "fullName" | "description" | "topics">,
): boolean {
  const repoName = (repo.fullName.split("/")[1] ?? repo.fullName).toLowerCase();
  if (LIST_REPO_NAME_PATTERNS.some((re) => re.test(repoName))) return true;
  if ((repo.topics ?? []).some((t) => LIST_TOPIC_RE.test(t.trim()))) return true;
  const desc = (repo.description ?? "").trim();
  if (desc && LIST_DESCRIPTION_PATTERNS.some((re) => re.test(desc))) return true;
  return false;
}

/** Deterministic ranking: stars descending, then fullName ascending (case-insensitive). */
export function rankRepos(repos: TrendingRepo[]): TrendingRepo[] {
  return [...repos].sort((a, b) => {
    if (b.stars !== a.stars) return b.stars - a.stars;
    const al = a.fullName.toLowerCase();
    const bl = b.fullName.toLowerCase();
    return al < bl ? -1 : al > bl ? 1 : 0;
  });
}

function rejectReason(
  repo: TrendingRepo,
  adoptedLower: ReadonlySet<string>,
  policy: SelectionPolicy,
  allowedLanguages: ReadonlySet<string>,
  deniedTopics: ReadonlySet<string>,
): { code: RejectionCode; reason: string } | null {
  if (repo.disabled) {
    return { code: "disabled", reason: "disabled repository" };
  }
  if (policy.excludeForks && repo.fork) {
    return { code: "fork", reason: "forked repository" };
  }
  if (policy.excludeArchived && repo.archived) {
    return { code: "archived", reason: "archived repository" };
  }
  if (repo.stars < policy.minStars) {
    return {
      code: "min-stars",
      reason: `stars (${repo.stars}) below minimum (${policy.minStars})`,
    };
  }
  if (policy.requireDescription && !(repo.description ?? "").trim()) {
    return { code: "missing-description", reason: "missing description" };
  }
  if (policy.excludeAwesomeLists && isListOrCollectionRepo(repo)) {
    return { code: "list-repo", reason: "awesome/list/collection repository" };
  }
  if (allowedLanguages.size > 0) {
    const lang = (repo.language ?? "").trim().toLowerCase();
    if (!lang || !allowedLanguages.has(lang)) {
      return {
        code: "language-not-allowed",
        reason: `language "${repo.language ?? "none"}" not in allow-list`,
      };
    }
  }
  if (deniedTopics.size > 0) {
    const hit = (repo.topics ?? []).find((t) => deniedTopics.has(t.trim().toLowerCase()));
    if (hit) {
      return { code: "denied-topic", reason: `topic "${hit}" is denied` };
    }
  }
  if (adoptedLower.has(repo.fullName.toLowerCase())) {
    return { code: "already-adopted", reason: "already adopted" };
  }
  return null;
}

/**
 * Rank candidates by stars, apply the selection policy first, and record the rejection
 * reason for every skipped candidate. `adopted` is compared case-insensitively.
 */
export function pickRepo(
  repos: TrendingRepo[],
  adopted: ReadonlySet<string>,
  policy: Partial<SelectionPolicy> = {},
): PickRepoResult {
  const resolved: SelectionPolicy = { ...DEFAULT_SELECTION_POLICY, ...policy };
  const adoptedLower = new Set<string>();
  for (const a of adopted) adoptedLower.add(a.toLowerCase());
  const allowedLanguages = new Set(
    (resolved.allowedLanguages ?? []).map((l) => l.trim().toLowerCase()).filter(Boolean),
  );
  const deniedTopics = new Set(
    resolved.deniedTopics.map((t) => t.trim().toLowerCase()).filter(Boolean),
  );

  const ranked = rankRepos(repos);
  const eligible: TrendingRepo[] = [];
  const rejected: RejectedCandidate[] = [];
  const decisions: CandidateDecision[] = [];
  let chosen: TrendingRepo | null = null;

  for (const repo of ranked) {
    const rejection = rejectReason(repo, adoptedLower, resolved, allowedLanguages, deniedTopics);
    if (rejection) {
      rejected.push({ repo, ...rejection });
      decisions.push({ repo, outcome: "rejected", ...rejection });
      continue;
    }
    eligible.push(repo);
    if (chosen === null) {
      chosen = repo;
      decisions.push({ repo, outcome: "chosen" });
    } else {
      decisions.push({ repo, outcome: "eligible" });
    }
  }

  return { chosen, eligible, rejected, decisions };
}

/** Optional post-fetch README check applied before invoking the LLM. */
export function evaluateReadmePolicy(
  readme: string,
  policy?: Partial<Pick<SelectionPolicy, "minReadmeChars">>,
): { ok: true } | { ok: false; code: "readme-too-short"; reason: string } {
  const min = Math.max(0, Math.floor(policy?.minReadmeChars ?? DEFAULT_SELECTION_POLICY.minReadmeChars));
  const length = readme.trim().length;
  if (min > 0 && length < min) {
    return {
      ok: false,
      code: "readme-too-short",
      reason: `README length (${length}) below minimum (${min})`,
    };
  }
  return { ok: true };
}

const NonNegIntSchema = (max: number) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(max));

const BoolFlagSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(["1", "0", "true", "false"]))
  .transform((v) => v === "1" || v === "true");

const TokenListSchema = z
  .string()
  .transform((s) =>
    s
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )
  .pipe(z.array(z.string().min(1)).min(1));

function readEnvValue<T>(
  env: Record<string, string | undefined>,
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
  warn: (msg: string) => void,
): T {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    warn(`Invalid ${key}="${raw}"; using default.`);
    return fallback;
  }
  return parsed.data;
}

/** Parse selection policy overrides from environment variables, warning and falling back on invalid values. */
export function parseSelectionPolicyFromEnv(
  env: Record<string, string | undefined>,
  warn: (msg: string) => void = console.warn,
): SelectionPolicy {
  return {
    minStars: readEnvValue(
      env,
      "AGENTS_ADOPT_MIN_STARS",
      NonNegIntSchema(1_000_000),
      DEFAULT_SELECTION_POLICY.minStars,
      warn,
    ),
    excludeForks: readEnvValue(
      env,
      "AGENTS_ADOPT_EXCLUDE_FORKS",
      BoolFlagSchema,
      DEFAULT_SELECTION_POLICY.excludeForks,
      warn,
    ),
    excludeArchived: readEnvValue(
      env,
      "AGENTS_ADOPT_EXCLUDE_ARCHIVED",
      BoolFlagSchema,
      DEFAULT_SELECTION_POLICY.excludeArchived,
      warn,
    ),
    requireDescription: readEnvValue(
      env,
      "AGENTS_ADOPT_REQUIRE_DESCRIPTION",
      BoolFlagSchema,
      DEFAULT_SELECTION_POLICY.requireDescription,
      warn,
    ),
    excludeAwesomeLists: readEnvValue(
      env,
      "AGENTS_ADOPT_EXCLUDE_LISTS",
      BoolFlagSchema,
      DEFAULT_SELECTION_POLICY.excludeAwesomeLists,
      warn,
    ),
    allowedLanguages: readEnvValue(
      env,
      "AGENTS_ADOPT_LANGUAGES",
      TokenListSchema,
      DEFAULT_SELECTION_POLICY.allowedLanguages,
      warn,
    ),
    deniedTopics: readEnvValue(
      env,
      "AGENTS_ADOPT_DENY_TOPICS",
      TokenListSchema,
      DEFAULT_SELECTION_POLICY.deniedTopics,
      warn,
    ),
    minReadmeChars: readEnvValue(
      env,
      "AGENTS_ADOPT_MIN_README_CHARS",
      NonNegIntSchema(500_000),
      DEFAULT_SELECTION_POLICY.minReadmeChars,
      warn,
    ),
  };
}

const MinutesSchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d+)?$/)
  .transform(Number)
  .pipe(z.number().finite().min(0).max(1440))
  .transform((m) => Math.round(m * 60_000));

/** Parse manual adoption cooldown override (`AGENTS_ADOPT_COOLDOWN_MS` or `AGENTS_ADOPT_COOLDOWN_MINUTES`). */
export function parseCooldownMsFromEnv(
  env: Record<string, string | undefined>,
  warn: (msg: string) => void = console.warn,
): number {
  const rawMs = env.AGENTS_ADOPT_COOLDOWN_MS;
  if (rawMs !== undefined && rawMs.trim() !== "") {
    return readEnvValue(
      env,
      "AGENTS_ADOPT_COOLDOWN_MS",
      NonNegIntSchema(86_400_000),
      DEFAULT_ADOPT_COOLDOWN_MS,
      warn,
    );
  }
  return readEnvValue(
    env,
    "AGENTS_ADOPT_COOLDOWN_MINUTES",
    MinutesSchema,
    DEFAULT_ADOPT_COOLDOWN_MS,
    warn,
  );
}
