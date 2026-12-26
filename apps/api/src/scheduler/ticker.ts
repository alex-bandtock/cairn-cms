export interface SchedulerTickerHandle {
  stop(): Promise<void>;
}

export function startSchedulerTicker(options: {
  runTick: () => Promise<unknown>;
  intervalMs: number;
  onError?: (err: unknown) => void;
}): SchedulerTickerHandle {
  const { runTick, intervalMs } = options;
  const onError =
    options.onError ??
    ((err: unknown) => {
      console.error('[cairn:scheduler] Tick error:', err);
    });

  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const timer = setInterval(() => {
    if (stopped || inFlight) return;
    inFlight = Promise.resolve()
      .then(() => runTick())
      .then(() => undefined)
      .catch((err) => {
        onError(err);
      })
      .finally(() => {
        inFlight = null;
      });
  }, intervalMs);

  timer.unref?.();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (inFlight) {
        await inFlight;
      }
    },
  };
}
