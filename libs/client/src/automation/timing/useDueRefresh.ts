import { useEffect, useReducer } from "react";

// The server starts due work within a second, so an ordinary start never flashes as waiting.
const GRACE = 1500;
const DAY = 86_400_000;

/** Render again after the next of these runs is due. Nothing arrives when it cannot start. */
export function useDueRefresh(times: (number | null | undefined)[]) {
  const [renders, refresh] = useReducer((count: number) => count + 1, 0);
  const now = Date.now();
  const next = Math.min(...times.map((at) => (at && at > now ? at : Infinity)));
  useEffect(() => {
    if (next === Infinity) return;
    // Browsers fire a timer beyond 24 days immediately.
    const timer = setTimeout(refresh, Math.min(next - Date.now() + GRACE, DAY));
    return () => clearTimeout(timer);
  }, [next, renders]);
}
