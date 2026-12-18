import {
  DEFAULT_ORDER,
  classifyError,
  cooldownUntil,
  isAvailable,
  resolveChain,
} from "@/domain/agents/failover";
import {
  ProviderHttpError,
  type LlmProvider,
  type LlmRequest,
  type ProviderId,
} from "@/domain/agents/types";
import {
  AllProvidersFailedError,
  type AgentStore,
  type LlmRouter,
  type RoutedResponse,
} from "./store-types";

type RouterStore = Pick<AgentStore, "getProviderStates" | "markProviderExhausted" | "clearProviderState">;

const snippet = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

/** Bookkeeping failures must never mask the answer (or the real provider error). */
async function safely(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch {
    // ignore
  }
}

/**
 * Provider selection with failover. The chain is `preferred` followed by the rest of
 * `order`. Providers without a key are skipped silently; providers in a persisted
 * cooldown are skipped without being called; a quota/credit failure persists a cooldown
 * so later calls (and other processes) skip that provider without trying it.
 */
export function createRouter(opts: {
  providers: LlmProvider[];
  store: RouterStore;
  order?: ProviderId[];
  now?: () => Date;
}): LlmRouter {
  const now = opts.now ?? (() => new Date());
  const order = opts.order ?? DEFAULT_ORDER;

  return {
    async complete(preferred, req: LlmRequest): Promise<RoutedResponse> {
      const chain = resolveChain(preferred, order);
      let states: Awaited<ReturnType<RouterStore["getProviderStates"]>> = {};
      try {
        states = await opts.store.getProviderStates();
      } catch {
        // A broken state table must not take the assistant down: behave as "no cooldowns".
      }

      const attempts: { provider: ProviderId; outcome: string }[] = [];
      const failedOver: ProviderId[] = [];

      for (const id of chain) {
        const provider = opts.providers.find((p) => p.id === id);
        if (!provider || !provider.isConfigured()) continue;

        const state = states[id];
        if (!isAvailable(state, now())) {
          attempts.push({
            provider: id,
            outcome: `cooling down until ${state!.exhaustedUntil.toISOString()}`,
          });
          failedOver.push(id);
          continue;
        }

        try {
          const res = await provider.complete(req);
          if (state) {
            // The stored cooldown has expired and the provider works again.
            await safely(() => opts.store.clearProviderState(id));
          }
          return { ...res, failedOver };
        } catch (err) {
          failedOver.push(id);
          if (err instanceof ProviderHttpError) {
            const cls = classifyError(id, err.status, err.body);
            if (cls === "exhausted") {
              const until = cooldownUntil(now(), err.retryAfterMs);
              await safely(() =>
                opts.store.markProviderExhausted(id, until, `HTTP ${err.status}: ${snippet(err.body, 160)}`),
              );
            }
            attempts.push({ provider: id, outcome: `${cls} (HTTP ${err.status})` });
          } else {
            const message = err instanceof Error ? err.message : String(err);
            attempts.push({ provider: id, outcome: `retry (error: ${snippet(message, 200)})` });
          }
        }
      }

      throw new AllProvidersFailedError(attempts);
    },
  };
}
