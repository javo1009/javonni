import { formatDateTime } from "@/lib/format";
import type { MessageView } from "@/services/agents/api-types";
import { ChatPanel, type ChatLine } from "./chat-panel";

export function AgentConversation({ messages, timeZone }: { messages: MessageView[]; timeZone: string }) {
  // Stored newest first; show oldest first like a chat. Only the talk between you and the Super Agent.
  const history: ChatLine[] = messages
    .filter((m) => m.fromName === null || m.toName === null)
    .toReversed()
    .map((m) => ({
      id: m.id,
      fromYou: m.fromName === null,
      name: m.fromName ?? "You",
      content: m.content,
      time: formatDateTime(new Date(m.createdAt), timeZone),
      provider: m.provider,
    }));

  return <ChatPanel history={history} />;
}
