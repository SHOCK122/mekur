import type {} from "temporal-polyfill/types/global";

/**
 * Makes `Temporal` available. Browsers that have it built in use that; the
 * polyfill is only fetched where it is missing. Has to finish before
 * anything uses `Temporal`, so `main.tsx` waits for it before rendering.
 */
export async function ensureTemporal(): Promise<void> {
  if (!("Temporal" in globalThis)) await import("temporal-polyfill/global");
}
