import * as z from "zod";

// GitHub "trending this week" helpers (search API). Pure: no fetch here.

export type TrendingRepo = {
  fullName: string;
  url: string;
  stars: number;
  description: string | null;
  language: string | null;
  defaultBranch: string;
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** YYYY-MM-DD (UTC) of the day 7 days before `now`. */
export function weekWindowStart(now: Date): string {
  return new Date(now.getTime() - WEEK_MS).toISOString().slice(0, 10);
}

export function buildSearchUrl(now: Date, perPage = 30): string {
  const n = Number.isFinite(perPage) ? Math.min(100, Math.max(1, Math.floor(perPage))) : 30;
  const q = encodeURIComponent(`created:>${weekWindowStart(now)}`);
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
});
const ResponseSchema = z.object({ items: z.array(ItemSchema) });

/** Validate a GitHub search payload. Archived, disabled and forked repos are skipped. */
export function parseSearchResponse(json: unknown): TrendingRepo[] {
  const parsed = ResponseSchema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first && first.path.length > 0 ? ` at ${first.path.join(".")}` : "";
    throw new Error(
      `Unexpected GitHub search response${where}: ${first?.message ?? "invalid payload"}`,
    );
  }
  return parsed.data.items
    .filter((i) => !i.archived && !i.disabled && !i.fork)
    .map((i) => ({
      fullName: i.full_name,
      url: i.html_url,
      stars: i.stargazers_count,
      description: i.description ?? null,
      language: i.language ?? null,
      defaultBranch: i.default_branch ?? "main",
    }));
}

/** Highest-starred repo not yet adopted. `adopted` is compared case-insensitively. */
export function pickRepo(repos: TrendingRepo[], adopted: ReadonlySet<string>): TrendingRepo | null {
  const seen = new Set<string>();
  for (const a of adopted) seen.add(a.toLowerCase());
  let best: TrendingRepo | null = null;
  for (const r of repos) {
    if (seen.has(r.fullName.toLowerCase())) continue;
    if (
      best === null ||
      r.stars > best.stars ||
      (r.stars === best.stars && r.fullName.toLowerCase() < best.fullName.toLowerCase())
    ) {
      best = r;
    }
  }
  return best;
}
