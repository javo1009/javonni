// E2E-only preload script loaded via NODE_OPTIONS="--import ./e2e/fake-github-preload.mjs"
// when running Playwright against a throwaway local server. Never imported by src/.
const realFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("https://api.github.com/search/repositories")) {
    return new Response(
      JSON.stringify({
        items: [
          {
            full_name: "e2e-org/study-kit",
            html_url: "https://github.com/e2e-org/study-kit",
            stargazers_count: 420,
            description: "Spaced repetition toolkit for exam preparation",
            language: "TypeScript",
            default_branch: "main",
            archived: false,
            disabled: false,
            fork: false,
            topics: ["education", "typescript"],
          },
          {
            full_name: "e2e-org/awesome-notes",
            html_url: "https://github.com/e2e-org/awesome-notes",
            stargazers_count: 999,
            description: "A curated list of study links",
            language: "Markdown",
            default_branch: "main",
            archived: false,
            disabled: false,
            fork: false,
            topics: ["awesome-list"],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url === "https://api.github.com/repos/e2e-org/study-kit/readme") {
    return new Response(
      "# Study Kit\nA deterministic fake README used only by Playwright E2E tests.",
      { status: 200, headers: { "Content-Type": "text/plain" } },
    );
  }
  return realFetch(input, init);
};
