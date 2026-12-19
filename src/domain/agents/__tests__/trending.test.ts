import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ADOPT_COOLDOWN_MS,
  DEFAULT_SELECTION_POLICY,
  buildSearchUrl,
  evaluateReadmePolicy,
  isListOrCollectionRepo,
  parseCooldownMsFromEnv,
  parseSearchResponse,
  parseSelectionPolicyFromEnv,
  pickRepo,
  rankRepos,
  weekWindowStart,
  type TrendingRepo,
} from "../trending";

const item = (over: Record<string, unknown> = {}) => ({
  full_name: "acme/widget",
  html_url: "https://github.com/acme/widget",
  stargazers_count: 100,
  description: "A widget toolkit for studying",
  language: "TypeScript",
  default_branch: "main",
  archived: false,
  disabled: false,
  fork: false,
  topics: ["education"],
  ...over,
});

const repo = (
  fullName: string,
  stars: number,
  over: Partial<TrendingRepo> = {},
): TrendingRepo => ({
  fullName,
  url: `https://github.com/${fullName}`,
  stars,
  description: `Project ${fullName}`,
  language: "TypeScript",
  defaultBranch: "main",
  fork: false,
  archived: false,
  disabled: false,
  topics: [],
  ...over,
});

describe("weekWindowStart / buildSearchUrl", () => {
  const now = new Date("2026-03-09T15:30:00Z");

  it("is 7 days earlier in UTC", () => {
    expect(weekWindowStart(now)).toBe("2026-03-02");
  });

  it("crosses month and year boundaries", () => {
    expect(weekWindowStart(new Date("2026-01-03T00:00:00Z"))).toBe("2025-12-27");
    expect(weekWindowStart(new Date("2026-03-03T23:59:59Z"))).toBe("2026-02-24");
  });

  it("uses UTC, not local time", () => {
    expect(weekWindowStart(new Date("2026-03-09T00:00:01Z"))).toBe("2026-03-02");
  });

  it("builds an encoded search URL with fork:false and archived:false by default", () => {
    const url = buildSearchUrl(now);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://api.github.com/search/repositories");
    expect(parsed.searchParams.get("q")).toBe("created:>2026-03-02 fork:false archived:false");
    expect(parsed.searchParams.get("sort")).toBe("stars");
    expect(parsed.searchParams.get("order")).toBe("desc");
    expect(parsed.searchParams.get("per_page")).toBe("30");
  });

  it("omits qualifiers when disabled in policy", () => {
    const q = new URL(
      buildSearchUrl(now, 20, { excludeForks: false, excludeArchived: false }),
    ).searchParams.get("q");
    expect(q).toBe("created:>2026-03-02");
  });

  it("honours and clamps per_page", () => {
    expect(new URL(buildSearchUrl(now, 10)).searchParams.get("per_page")).toBe("10");
    expect(new URL(buildSearchUrl(now, 1000)).searchParams.get("per_page")).toBe("100");
    expect(new URL(buildSearchUrl(now, 0)).searchParams.get("per_page")).toBe("1");
    expect(new URL(buildSearchUrl(now, Number.NaN)).searchParams.get("per_page")).toBe("30");
  });
});

describe("parseSearchResponse", () => {
  it("maps fields including flags and topics to TrendingRepo", () => {
    expect(parseSearchResponse({ total_count: 1, items: [item()] })).toEqual([
      {
        fullName: "acme/widget",
        url: "https://github.com/acme/widget",
        stars: 100,
        description: "A widget toolkit for studying",
        language: "TypeScript",
        defaultBranch: "main",
        fork: false,
        archived: false,
        disabled: false,
        topics: ["education"],
      },
    ]);
  });

  it("retains archived, disabled and forked flags so pickRepo can report rejection reasons", () => {
    const out = parseSearchResponse({
      items: [
        item({ full_name: "a/archived", archived: true }),
        item({ full_name: "a/disabled", disabled: true }),
        item({ full_name: "a/fork", fork: true }),
        item({ full_name: "a/good" }),
      ],
    });
    expect(out.map((r) => [r.fullName, r.archived, r.disabled, r.fork])).toEqual([
      ["a/archived", true, false, false],
      ["a/disabled", false, true, false],
      ["a/fork", false, false, true],
      ["a/good", false, false, false],
    ]);
  });

  it("accepts null description/language and missing optional flags", () => {
    const out = parseSearchResponse({
      items: [
        {
          full_name: "a/b",
          html_url: "https://github.com/a/b",
          stargazers_count: 5,
          description: null,
          language: null,
        },
      ],
    });
    expect(out).toEqual([
      {
        fullName: "a/b",
        url: "https://github.com/a/b",
        stars: 5,
        description: null,
        language: null,
        defaultBranch: "main",
        fork: false,
        archived: false,
        disabled: false,
        topics: [],
      },
    ]);
  });

  it("returns [] for an empty result", () => {
    expect(parseSearchResponse({ items: [] })).toEqual([]);
  });

  it("throws a clear Error on malformed payloads", () => {
    for (const bad of [
      null,
      undefined,
      "x",
      42,
      [],
      {},
      { items: "nope" },
      { message: "API rate limit exceeded" },
    ]) {
      expect(() => parseSearchResponse(bad)).toThrow(/Unexpected GitHub search response/);
    }
  });

  it("throws when an item is malformed, naming the location", () => {
    expect(() => parseSearchResponse({ items: [item({ stargazers_count: "many" })] })).toThrow(
      /items\.0\.stargazers_count/,
    );
    expect(() => parseSearchResponse({ items: [{ html_url: "x", stargazers_count: 1 }] })).toThrow(
      /full_name/,
    );
  });
});

describe("isListOrCollectionRepo", () => {
  it("detects awesome repos, list names, awesome topics, and collection descriptions", () => {
    expect(isListOrCollectionRepo(repo("org/awesome-typescript", 500))).toBe(true);
    expect(isListOrCollectionRepo(repo("org/react-awesome", 500))).toBe(true);
    expect(isListOrCollectionRepo(repo("org/list-of-tools", 500))).toBe(true);
    expect(isListOrCollectionRepo(repo("org/sql-cheatsheet", 500))).toBe(true);
    expect(isListOrCollectionRepo(repo("org/foo", 500, { topics: ["awesome-list"] }))).toBe(true);
    expect(
      isListOrCollectionRepo(
        repo("org/bar", 500, { description: "A curated list of useful developer tools" }),
      ),
    ).toBe(true);
    expect(
      isListOrCollectionRepo(
        repo("org/baz", 500, { description: "Collection of free resources and tutorials" }),
      ),
    ).toBe(true);
  });

  it("keeps ordinary software repositories", () => {
    expect(
      isListOrCollectionRepo(
        repo("org/study-tracker", 500, {
          description: "Spaced repetition flashcard engine written in TypeScript",
          topics: ["typescript", "education"],
        }),
      ),
    ).toBe(false);
    expect(
      isListOrCollectionRepo(
        repo("org/list-renderer", 500, {
          description: "Fast virtualized list rendering component for React apps",
        }),
      ),
    ).toBe(false);
  });
});

describe("rankRepos and pickRepo", () => {
  it("ranks by stars descending and breaks ties deterministically by fullName", () => {
    const repos = [repo("z/repo", 50), repo("a/repo", 50), repo("b/high", 500), repo("c/low", 25)];
    expect(rankRepos(repos).map((r) => r.fullName)).toEqual([
      "b/high",
      "a/repo",
      "z/repo",
      "c/low",
    ]);
  });

  it("applies every selection rule and returns explicit rejection reasons", () => {
    const repos = [
      repo("a/disabled", 900, { disabled: true }),
      repo("a/fork", 850, { fork: true }),
      repo("a/archived", 800, { archived: true }),
      repo("a/no-desc", 750, { description: "   " }),
      repo("a/awesome-stuff", 700),
      repo("a/rust-only", 650, { language: "Rust" }),
      repo("a/denied-topic", 600, { topics: ["cryptocurrency"] }),
      repo("a/already", 550),
      repo("a/winner", 500, { language: "TypeScript", topics: ["web"] }),
      repo("a/runner-up", 400, { language: "Python" }),
      repo("a/too-small", 10),
    ];

    const res = pickRepo(repos, new Set(["A/ALREADY"]), {
      allowedLanguages: ["typescript", "python"],
      deniedTopics: ["Cryptocurrency"],
    });

    expect(res.chosen?.fullName).toBe("a/winner");
    expect(res.eligible.map((r) => r.fullName)).toEqual(["a/winner", "a/runner-up"]);
    expect(res.rejected.map((r) => [r.repo.fullName, r.code])).toEqual([
      ["a/disabled", "disabled"],
      ["a/fork", "fork"],
      ["a/archived", "archived"],
      ["a/no-desc", "missing-description"],
      ["a/awesome-stuff", "list-repo"],
      ["a/rust-only", "language-not-allowed"],
      ["a/denied-topic", "denied-topic"],
      ["a/already", "already-adopted"],
      ["a/too-small", "min-stars"],
    ]);
    expect(res.decisions.find((d) => d.repo.fullName === "a/winner")?.outcome).toBe("chosen");
    expect(res.decisions.find((d) => d.repo.fullName === "a/runner-up")?.outcome).toBe("eligible");
  });

  it("allows disabling optional policy restrictions", () => {
    const r = repo("a/awesome-fork", 5, { fork: true, archived: true, description: null });
    const res = pickRepo([r], new Set(), {
      minStars: 0,
      excludeForks: false,
      excludeArchived: false,
      requireDescription: false,
      excludeAwesomeLists: false,
    });
    expect(res.chosen?.fullName).toBe("a/awesome-fork");
  });

  it("returns null when empty or all candidates are rejected", () => {
    expect(pickRepo([], new Set()).chosen).toBeNull();
    expect(pickRepo([repo("a/b", 100)], new Set(["a/b"])).chosen).toBeNull();
  });
});

describe("evaluateReadmePolicy", () => {
  it("allows any README when minReadmeChars is 0", () => {
    expect(evaluateReadmePolicy("", { minReadmeChars: 0 })).toEqual({ ok: true });
  });

  it("rejects READMEs shorter than minReadmeChars", () => {
    const res = evaluateReadmePolicy("   hi   ", { minReadmeChars: 20 });
    expect(res).toEqual({
      ok: false,
      code: "readme-too-short",
      reason: "README length (2) below minimum (20)",
    });
    expect(evaluateReadmePolicy("x".repeat(20), { minReadmeChars: 20 })).toEqual({ ok: true });
  });
});

describe("env policy parsing", () => {
  it("returns defaults when env vars are unset", () => {
    const warn = vi.fn();
    expect(parseSelectionPolicyFromEnv({}, warn)).toEqual(DEFAULT_SELECTION_POLICY);
    expect(parseCooldownMsFromEnv({}, warn)).toBe(DEFAULT_ADOPT_COOLDOWN_MS);
    expect(warn).not.toHaveBeenCalled();
  });

  it("parses valid overrides", () => {
    const warn = vi.fn();
    const policy = parseSelectionPolicyFromEnv(
      {
        AGENTS_ADOPT_MIN_STARS: "120",
        AGENTS_ADOPT_EXCLUDE_FORKS: "false",
        AGENTS_ADOPT_EXCLUDE_ARCHIVED: "0",
        AGENTS_ADOPT_REQUIRE_DESCRIPTION: "false",
        AGENTS_ADOPT_EXCLUDE_LISTS: "0",
        AGENTS_ADOPT_LANGUAGES: "TypeScript, Python ",
        AGENTS_ADOPT_DENY_TOPICS: "nft, casino",
        AGENTS_ADOPT_MIN_README_CHARS: "250",
      },
      warn,
    );
    expect(policy).toEqual({
      minStars: 120,
      excludeForks: false,
      excludeArchived: false,
      requireDescription: false,
      excludeAwesomeLists: false,
      allowedLanguages: ["TypeScript", "Python"],
      deniedTopics: ["nft", "casino"],
      minReadmeChars: 250,
    });
    expect(parseCooldownMsFromEnv({ AGENTS_ADOPT_COOLDOWN_MINUTES: "5" }, warn)).toBe(300_000);
    expect(parseCooldownMsFromEnv({ AGENTS_ADOPT_COOLDOWN_MS: "1500" }, warn)).toBe(1500);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns and falls back to defaults for invalid values", () => {
    const warn = vi.fn();
    const policy = parseSelectionPolicyFromEnv(
      {
        AGENTS_ADOPT_MIN_STARS: "many",
        AGENTS_ADOPT_EXCLUDE_FORKS: "maybe",
        AGENTS_ADOPT_LANGUAGES: " , , ",
        AGENTS_ADOPT_MIN_README_CHARS: "-1",
      },
      warn,
    );
    expect(policy).toEqual(DEFAULT_SELECTION_POLICY);
    expect(parseCooldownMsFromEnv({ AGENTS_ADOPT_COOLDOWN_MS: "bad" }, warn)).toBe(
      DEFAULT_ADOPT_COOLDOWN_MS,
    );
    expect(warn).toHaveBeenCalledTimes(5);
  });
});
