import { useCallback, useState } from "react";

/** Whether something the person asked for is on its way, unlike what the screen does by itself. */
export function useAsked(): [asked: boolean, ask: (work: Promise<unknown>) => void] {
  const [asked, setAsked] = useState(false);
  const ask = useCallback((work: Promise<unknown>) => {
    setAsked(true);
    void work.finally(() => setAsked(false));
  }, []);
  return [asked, ask];
}
