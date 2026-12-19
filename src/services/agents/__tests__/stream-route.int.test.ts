import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agentMessages, agents, auditLog } from "@/db/schema";
import { createSseParser, type ChatStreamEvent } from "@/domain/agents/stream";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import type { Actor } from "../../types";
import type { ChatResult } from "../api-types";
import { createDbStore } from "../store";

let currentDb: TestDb;
let cookieHeader = "";

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(cookieHeader);
      return m ? { name, value: m[1] } : undefined;
    },
  }),
}));

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return {
    ...actual,
    getDb: () => currentDb.db,
  };
});

import { POST } from "@/app/api/admin/agents/chat/route";
import { encrypt, SESSION_COOKIE } from "@/server/session";

let admin: Actor;
let teacher: Actor;
let student: Actor;
const origSecret = process.env.SESSION_SECRET;
const origFake = process.env.AGENTS_FAKE_PROVIDER;

async function cookieFor(actor: Actor): Promise<string> {
  const token = await encrypt({ sub: actor.id, role: actor.role });
  return `${SESSION_COOKIE}=${token}`;
}

async function readSse(res: Response): Promise<ChatStreamEvent<ChatResult>[]> {
  const text = await res.text();
  const events: ChatStreamEvent<ChatResult>[] = [];
  const parser = createSseParser<ChatResult>((ev) => events.push(ev));
  parser.push(text);
  parser.flush();
  return events;
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "integration-test-session-secret-0123456789";
  process.env.AGENTS_FAKE_PROVIDER = "1";
  currentDb = await createTestDb();
  admin = await makeActor(currentDb.db, "stream-admin@x.test", "admin");
  teacher = await makeActor(currentDb.db, "stream-teacher@x.test", "teacher");
  student = await makeActor(currentDb.db, "stream-student@x.test", "student");
});

beforeEach(() => {
  cookieHeader = "";
});

afterAll(async () => {
  process.env.SESSION_SECRET = origSecret;
  process.env.AGENTS_FAKE_PROVIDER = origFake;
  await currentDb.drop();
});

describe("POST /api/admin/agents/chat", () => {
  it("rejects unauthenticated callers with 401 and non-admins with 403", async () => {
    const req = () =>
      new Request("http://localhost/api/admin/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hello" }),
      });

    const unauth = await POST(req());
    expect(unauth.status).toBe(401);

    cookieHeader = await cookieFor(teacher);
    expect((await POST(req())).status).toBe(403);

    cookieHeader = await cookieFor(student);
    expect((await POST(req())).status).toBe(403);

    expect(await currentDb.db.select().from(agents)).toHaveLength(0);
    expect(await currentDb.db.select().from(agentMessages)).toHaveLength(0);
    expect(await currentDb.db.select().from(auditLog).where(eq(auditLog.action, "agents.chat"))).toHaveLength(0);
  });

  it("validates message JSON and bounds before opening a stream", async () => {
    cookieHeader = await cookieFor(admin);
    const badJson = await POST(
      new Request("http://localhost/api/admin/agents/chat", {
        method: "POST",
        body: "{oops",
      }),
    );
    expect(badJson.status).toBe(400);

    const empty = await POST(
      new Request("http://localhost/api/admin/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "   " }),
      }),
    );
    expect(empty.status).toBe(400);
  });

  it("streams agent_started, reply, and done in order for a normal turn", async () => {
    cookieHeader = await cookieFor(admin);
    const res = await POST(
      new Request("http://localhost/api/admin/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "stream hello" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = await readSse(res);
    expect(events.map((e) => e.type)).toEqual(["agent_started", "reply", "done"]);
    expect(events[0]).toMatchObject({ type: "agent_started", agentName: "Super Agent", depth: 0 });
    expect(events[1]).toMatchObject({
      type: "reply",
      agentName: "Super Agent",
      reply: "Fake reply: stream hello",
    });
    expect(events[2]).toMatchObject({
      type: "done",
      result: { reply: "Fake reply: stream hello", partial: false },
    });
  });

  it("streams agent_started, delegated, child agent_started, reply, and done in order", async () => {
    const store = createDbStore(currentDb.db);
    const root = await store.ensureSuperAgent();
    await currentDb.db
      .update(agents)
      .set({ role: "Coordinator FAKE_DELEGATE:Helper" })
      .where(eq(agents.id, root.id));
    await store.createAgent({
      parentId: root.id,
      name: "Helper",
      role: "Assists the root agent",
      preferredProvider: "openai",
      depth: 1,
    });

    cookieHeader = await cookieFor(admin);
    const res = await POST(
      new Request("http://localhost/api/admin/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "coordinate this" }),
      }),
    );
    expect(res.status).toBe(200);
    const events = await readSse(res);
    expect(events.map((e) => e.type)).toEqual([
      "agent_started",
      "delegated",
      "agent_started",
      "reply",
      "done",
    ]);
    expect(events[0]).toMatchObject({ type: "agent_started", agentName: "Super Agent", depth: 0 });
    expect(events[1]).toMatchObject({
      type: "delegated",
      fromAgent: "Super Agent",
      toAgent: "Helper",
      spawned: false,
    });
    expect(events[2]).toMatchObject({ type: "agent_started", agentName: "Helper", depth: 1 });
    expect(events[3]).toMatchObject({
      type: "reply",
      agentName: "Super Agent",
    });
    expect(events[4]?.type).toBe("done");
  });
});
