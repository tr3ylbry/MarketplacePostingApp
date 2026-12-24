"use client";

import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

export const editorRoutes = {
  inventory: "/listings",
  new: "/listings/new",
  ebay: "/settings/integrations/ebay",
  reverb: "/settings/integrations/reverb",
} as const;
export type EditorDestination = keyof typeof editorRoutes;

type Guard = (target: EditorDestination) => boolean;
const Navigation = createContext<RefObject<Guard | null> | null>(null);

export function EditorNavigation({ children }: { children: ReactNode }) {
  const guard = useRef<Guard | null>(null);
  return <Navigation.Provider value={guard}>{children}</Navigation.Provider>;
}

export function useEditorGuard(guard: Guard) {
  const active = useContext(Navigation);
  useLayoutEffect(() => {
    if (!active) return;
    active.current = guard;
    return () => {
      if (active.current === guard) active.current = null;
    };
  }, [active, guard]);
}

export function useStudioNavigation() {
  const active = useContext(Navigation);
  return (target: EditorDestination) => active?.current?.(target) ?? true;
}
