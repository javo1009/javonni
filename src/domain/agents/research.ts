export const assignmentStatuses = ["backlog", "queued", "running", "review", "completed", "failed", "cancelled"] as const;
export type AssignmentStatus = typeof assignmentStatuses[number];
export const ASSIGNMENT_LIMIT = 6;
export const DAILY_LIMIT = 30;
export type ResearchReport = {
  summary: string;
  findings: { text: string; sourceId: string; quote: string }[];
  risks: string[];
  recommendations: string[];
};

/** GitHub owner and repository only. Never accept a URL, path traversal or encoded path. */
export function isPublicRepo(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i.test(value);
}
