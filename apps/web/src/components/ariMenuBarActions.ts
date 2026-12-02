import type { AnyRouter } from "@tanstack/react-router";

import { openCommandPalette } from "../commandPaletteBus";
import { registerMenuAction } from "../shortcuts/dispatcher";

export function registerAriMenuBarActions(router: AnyRouter): () => void {
  const disposers = [
    registerMenuAction("ari.threadSearch", () => openCommandPalette()),
    registerMenuAction("ari.openSettings", () => {
      if (router.state.location.pathname !== "/settings/ari")
        void router.navigate({ to: "/settings/ari" });
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
