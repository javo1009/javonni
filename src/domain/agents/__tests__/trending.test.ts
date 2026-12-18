import { describe, expect, it } from "vitest";
import {
  buildSearchUrl,
  parseSearchResponse,
  pickRepo,
  weekWindowStart,
  type TrendingRepo,
} from "../trending";

const item = (over: Record<string, unknown> = {}) => ({
  full_name: "acme/widget",
  html_url: "https://github.com/acme/widget",
  stargazers_count: 100,
  description: "A widget",
  language: "TypeScript",
  default_branch: "main",
  archived: false,
  disabled: false,
  fork: false,
  ...over,
});

const repo = (fullName: string, stars: number): TrendingRepo => ({
  fullName,
  url: `https://github.com/${fullName}`,
  stars,
  description: null,
  language: null,
  defaultBranch: "main",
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

  it("builds an encoded search URL", () => {
    const url = buildSearchUrl(now);
    expect(url).toBe(
      "https://api.github.com/search/repositories?q=created%3A%3E2026-03-02&sort=stars&order=desc&per_page=30",
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get("q")).toBe("created:>2026-03-02");
    expect(parsed.searchParams.get("sort")).toBe("stars");
    expect(parsed.searchParams.get("order")).toBe("desc");
  });

  it("honours and clamps per_page", () => {
    expect(new URL(buildSearchUrl(now, 10)).searchParams.get("per_page")).toBe("10");
    expect(new URL(buildSearchUrl(now, 1000)).searchParams.get("per_page")).toBe("100");
    expect(new URL(buildSearchUrl(now, 0)).searchParams.get("per_page")).toBe("1");
    expect(new URL(buildSearchUrl(now, Number.NaN)).searchParams.get("per_page")).toBe("30");
  });
});

describe("parseSearchResponse", () => {
  it("maps fields to TrendingRepo", () => {
    expect(parseSearchResponse({ total_count: 1, items: [item()] })).toEqual([
      {
        fullName: "acme/widget",
        url: "https://github.com/acme/widget",
        stars: 100,
        description: "A widget",
        language: "TypeScript",
        defaultBranch: "main",
      },
    ]);
  });

  it("skips archived, disabled and forked repos", () => {
    const out = parseSearchResponse({
      items: [
        item({ full_name: "a/archived", archived: true }),
        item({ full_name: "a/disabled", disabled: true }),
        item({ full_name: "a/fork", fork: true }),
        item({ full_name: "a/good" }),
      ],
    });
    expect(out.map((r) => r.fullName)).toEqual(["a/good"]);
  });

  it("accepts null description/language and missing optional flags", () => {
    const out = parseSearchResponse({
      items: [{ full_name: "a/b", html_url: "https://github.com/a/b", stargazers_count: 5, description: null, language: null }],
    });
    expect(out).toEqual([
      { fullName: "a/b", url: "https://github.com/a/b", stars: 5, description: null, language: null, defaultBranch: "main" },
    ]);
  });

  it("returns [] for an empty result", () => {
    expect(parseSearchResponse({ items: [] })).toEqual([]);
  });

  it("throws a clear Error on malformed payloads", () => {
    for (const bad of [null, undefined, "x", 42, [], {}, { items: "nope" }, { message: "API rate limit exceeded" }]) {
      expect(() => parseSearchResponse(bad)).toThrow(/Unexpected GitHub search response/);
    }
  });

  it("throws when an item is malformed, naming the location", () => {
    expect(() => parseSearchResponse({ items: [item({ stargazers_count: "many" })] })).toThrow(/items\.0\.stargazers_count/);
    expect(() => parseSearchResponse({ items: [{ html_url: "x", stargazers_count: 1 }] })).toThrow(/full_name/);
  });
});

describe("pickRepo", () => {
  const repos = [repo("a/low", 10), repo("b/high", 500), repo("c/mid", 100)];

  it("picks the highest-starred repo regardless of input order", () => {
    expect(pickRepo(repos, new Set())?.fullName).toBe("b/high");
    expect(pickRepo([...repos].reverse(), new Set())?.fullName).toBe("b/high");
  });

  it("skips adopted repos", () => {
    expect(pickRepo(repos, new Set(["b/high"]))?.fullName).toBe("c/mid");
    expect(pickRepo(repos, new Set(["b/high", "c/mid"]))?.fullName).toBe("a/low");
  });

  it("compares adopted keys case-insensitively", () => {
    expect(pickRepo(repos, new Set(["b/high".toUpperCase()]))?.fullName).toBe("c/mid");
    expect(pickRepo([repo("Mixed/Case", 900), repo("x/y", 1)], new Set(["mixed/case"]))?.fullName).toBe("x/y");
  });

  it("returns null when nothing is left or the list is empty", () => {
    expect(pickRepo(repos, new Set(["a/low", "b/high", "c/mid"]))).toBeNull();
    expect(pickRepo([], new Set())).toBeNull();
  });

  it("breaks star ties deterministically by name", () => {
    const tied = [repo("z/repo", 50), repo("a/repo", 50)];
    expect(pickRepo(tied, new Set())?.fullName).toBe("a/repo");
    expect(pickRepo([...tied].reverse(), new Set())?.fullName).toBe("a/repo");
  });
});
