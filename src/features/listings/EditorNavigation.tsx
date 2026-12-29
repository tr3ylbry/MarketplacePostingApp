"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

export const editorRoutes = {
  inventory: "/listings",
  new: "/listings/new",
  ebay: "/settings/integrations/ebay",
  reverb: "/settings/integrations/reverb",
} as const;
export type EditorDestination = keyof typeof editorRoutes;

type Guard = (target: EditorDestination) => boolean;
const Navigation = createContext<RefObject<Guard | null> | null>(null);

const SignOutLocked = createContext(false);
const SetSignOutLocked = createContext<((locked: boolean) => void) | null>(null);

export function useSignOutGuard(blocked: boolean) {
  const setLocked = useContext(SetSignOutLocked);
  useLayoutEffect(() => {
    setLocked?.(blocked);
    return () => setLocked?.(false);
  }, [blocked, setLocked]);
}

export function useSignOutLocked() {
  return useContext(SignOutLocked);
}

export function EditorNavigation({ children }: { children: ReactNode }) {
  const guard = useRef<Guard | null>(null);
  const [locked, setLocked] = useState(false);
  return <Navigation.Provider value={guard}>
    <SetSignOutLocked.Provider value={setLocked}>
      <SignOutLocked.Provider value={locked}>{children}</SignOutLocked.Provider>
    </SetSignOutLocked.Provider>
  </Navigation.Provider>;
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
