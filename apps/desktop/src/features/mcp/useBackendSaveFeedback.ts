import { useLayoutEffect, useRef, useState } from "react";

// The management page refreshes its shared error on navigation, but an
// editor's last failed explicit save still describes that editor's draft.
export function useBackendSaveFeedback(currentError: string, busy: boolean) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(false);

  useLayoutEffect(() => {
    if (pending.current && !busy && currentError) {
      pending.current = false;
      setFeedback(currentError);
    }
  }, [attempt, busy, currentError]);

  const beginSave = () => {
    pending.current = true;
    setFeedback(null);
    // A local validation failure may repeat the previous error without an
    // intervening busy render. Observe it as a fresh explicit attempt.
    setAttempt((value) => value + 1);
  };
  return { beginSave, error: feedback ?? currentError };
}
