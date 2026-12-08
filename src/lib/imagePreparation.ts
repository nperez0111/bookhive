// Fixed phase labels only. Entries exist solely while an admitted image owns a
// preparation slot; neither URLs nor header values are copied into this state.
type Phase = "route" | "upstream_headers" | "response" | "etag";
const tracked = new WeakMap<Request, { phase: Phase; since: number; now: () => number }>();

export function trackImagePreparation(request: Request, now: () => number) {
  const state = { phase: "route" as Phase, since: now(), now };
  tracked.set(request, state);
  return {
    state,
    dispose: () => {
      if (tracked.get(request) === state) tracked.delete(request);
    },
  };
}

export function markImagePreparation(request: Request | undefined, phase: Phase) {
  const state = request && tracked.get(request);
  if (!state || state.phase === phase) return;
  state.phase = phase;
  state.since = state.now();
}
