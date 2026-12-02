import type { AnyRouter } from "@tanstack/react-router";

import { openCommandPalette } from "../commandPaletteBus";
import { registerMenuAction } from "../shortcuts/dispatcher";

export function registerAriMenuBarActions(router: AnyRouter): () => void {
  return registerMenuAction("ari.openSettings", () => {
    if (router.state.location.pathname !== "/settings/ari")
      void router.navigate({ to: "/settings/ari" });
  });
}

/**
 * The palette registers this once it is mounted: a search asked for while the window
 * was closed then opens it, instead of reaching a palette that is not there yet.
 */
export function registerAriThreadSearchAction(): () => void {
  return registerMenuAction("ari.threadSearch", () => openCommandPalette());
}
