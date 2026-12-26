import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export interface LiveAnnouncerContextValue {
  announce: (message: string, politeness?: 'polite' | 'assertive', delayMs?: number) => void;
  clear: () => void;
}

const LiveAnnouncerContext = createContext<LiveAnnouncerContextValue>({
  announce: () => {},
  clear: () => {},
});

export function LiveAnnouncerProvider({ children }: { children: React.ReactNode }) {
  const [politeMsg, setPoliteMsg] = useState('');
  const [assertiveMsg, setAssertiveMsg] = useState('');
  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const clear = useCallback(() => {
    clearTimers();
    setPoliteMsg('');
    setAssertiveMsg('');
  }, [clearTimers]);

  const announce = useCallback(
    (message: string, politeness: 'polite' | 'assertive' = 'polite', delayMs = 50) => {
      const setter = politeness === 'assertive' ? setAssertiveMsg : setPoliteMsg;
      setter('');
      const timer = window.setTimeout(() => {
        setter(message);
      }, delayMs);
      timersRef.current.push(timer);
    },
    [],
  );

  const value = useMemo(() => ({ announce, clear }), [announce, clear]);

  return (
    <LiveAnnouncerContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
        data-testid="live-region-polite"
      >
        {politeMsg}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="visually-hidden"
        data-testid="live-region-assertive"
      >
        {assertiveMsg}
      </div>
    </LiveAnnouncerContext.Provider>
  );
}

export function useLiveAnnouncer(): LiveAnnouncerContextValue {
  return useContext(LiveAnnouncerContext);
}
