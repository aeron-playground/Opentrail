import { useCallback, useEffect, useRef, useState } from "react";

/** Whether the person touched this part of the screen in the last `idleMs`. Opening it counts. */
export function useInUse(idleMs: number): { inUse: boolean; touch: () => void } {
  const [inUse, setInUse] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const touch = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setInUse(false), idleMs);
    setInUse(true);
  }, [idleMs]);

  useEffect(() => {
    touch();
    return () => clearTimeout(timer.current);
  }, [touch]);

  return { inUse, touch };
}
