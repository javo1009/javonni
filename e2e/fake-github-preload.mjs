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
            full_name: "e2e-org/research-kit",
            html_url: "https://github.com/e2e-org/research-kit",
            stargazers_count: 420,
            description: "Tools for comparing research sources",
            language: "TypeScript",
            default_branch: "main",
            archived: false,
            disabled: false,
            fork: false,
            topics: ["research", "typescript"],
          },
          {
            full_name: "e2e-org/awesome-notes",
            html_url: "https://github.com/e2e-org/awesome-notes",
            stargazers_count: 999,
            description: "A curated list of resource links",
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
  if (url === "https://api.github.com/repos/e2e-org/research-kit/readme") {
    return new Response(
      "# Research Kit\nA deterministic fake README used only by Playwright E2E tests.",
      { status: 200, headers: { "Content-Type": "text/plain" } },
    );
  }
  return realFetch(input, init);
};
