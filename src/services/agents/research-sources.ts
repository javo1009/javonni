import { eq } from "drizzle-orm";
import * as z from "zod";
import { type researchAssignments, researchSources } from "@/db/schema";
import { isPublicRepo, type ResearchReport } from "@/domain/agents/research";
import { type Db, ValidationError } from "@/services/types";
import { fetchReadme, README_CHAR_CAP, redactSecrets, sanitizeUntrusted } from "./adoption";

type Source = typeof researchSources.$inferSelect;
type Assignment = typeof researchAssignments.$inferSelect;

/** Retries and revisions must cite the same text, even if the public README has changed. */
export async function collectSources(
  db: Db,
  assignment: Assignment,
  fetchImpl: typeof fetch = fetch,
): Promise<Source[]> {
  const { id: assignmentId, repository, referenceText } = assignment;
  const load = () =>
    db
      .select()
      .from(researchSources)
      .where(eq(researchSources.assignmentId, assignmentId))
      .orderBy(researchSources.sourceId);
  const saved = await load();
  if (saved.length) return saved;

  const rows: (typeof researchSources.$inferInsert)[] = [];
  function add(title: string, url: string | null, raw: string) {
    const content = redactSecrets(sanitizeUntrusted(raw)).slice(0, README_CHAR_CAP).trim();
    if (!content) throw new ValidationError(`${title} is empty or unavailable.`);
    rows.push({ assignmentId, sourceId: `S${rows.length + 1}`, title, url, content });
  }
  if (referenceText.trim()) add("Pasted reference", null, referenceText);
  if (repository) {
    if (!isPublicRepo(repository)) throw new ValidationError("Expected a public GitHub owner/repository.");
    // Public repositories only. Never pass the weekly importer's optional GitHub credentials.
    const raw = await fetchReadme(fetchImpl, repository).catch(() => {
      throw new ValidationError("Could not download the public GitHub README. Verify the name or retry later.");
    });
    add(`${repository} README`, `https://github.com/${repository}#readme`, raw);
  }
  if (!rows.length) throw new ValidationError("Supply reference text or a public GitHub repository.");

  // One statement makes all sources visible together. A worker taking over an expired lease
  // can race this fetch, in which case the first saved snapshot wins for both workers.
  await db.insert(researchSources).values(rows).onConflictDoNothing();
  return load();
}

export class InvalidReportError extends ValidationError {}

const field = z.string().trim().min(1).max(700);
const list = z.array(field).min(1).max(12);
const reportSchema = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  findings: z
    .array(z.strictObject({ text: field, sourceId: field, quote: field }))
    .min(1)
    .max(12),
  risks: list,
  recommendations: list,
});

/** Check every finding against the persisted evidence before it reaches the review queue. */
export function validateReport(input: unknown, sources: Pick<Source, "sourceId" | "content">[]): ResearchReport {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      throw new InvalidReportError("The research report is not valid JSON.");
    }
  }
  const parsed = reportSchema.safeParse(input);
  if (!parsed.success) throw new InvalidReportError("The research report has missing or invalid sections.");
  for (const { sourceId, quote } of parsed.data.findings) {
    const source = sources.find((candidate) => candidate.sourceId === sourceId);
    if (!source?.content.includes(quote)) {
      throw new InvalidReportError("A finding cites an unknown source or a quote absent from that source.");
    }
  }
  return parsed.data;
}
