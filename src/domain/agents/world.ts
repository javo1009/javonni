import type { AgentNode } from "./types";

export const ACADEMY_XP = 5;
export type WorldKind = "reading" | "working" | "studying" | "delegating" | "completed" | "interrupted" |
  "passed" | "retry" | "spawned" | "retired" | "lesson" | "error";

type Assignment = { id: string; title: string };

export type WorldAgent = AgentNode & {
  assignmentId: string | null;
  state: "idle" | "working" | "reading" | "delegating" | "studying";
  tasks: number;
  errors: number;
  passed: number;
};

export type WorldEvent = {
  id: number;
  agentId: string;
  targetId: string | null;
  assignment: Assignment | null;
  kind: WorldKind;
  at: string;
  name: string;
};

export type WorldSnapshot = {
  day: string;
  assignment: Assignment | null;
  agents: WorldAgent[];
  events: WorldEvent[];
  reviews: {
    day: string;
    retiredId: string | null;
    retiredName: string | null;
    successorId: string | null;
    errors: number;
    tasks: number;
  }[];
  lessonCount: number;
  detail: {
    agentId: string;
    tasks: { id: string; assignment: Assignment | null; at: string; answer: string | null; error: string | null }[];
    memories: { kind: string; content: string; source: string; at: string }[];
  };
};

export function lessonDraft(situation: string, correction: string) {
  const topic = situation.trim().replace(/\s+/g, " ");
  const advice = correction.trim().replace(/\s+/g, " ");
  return { answer: advice, content: topic + " — " + advice, question: "Which practice applies here? " + topic };
}
