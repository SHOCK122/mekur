/**
 * Runs at most `maxActive` tasks at once and keeps up to `maxWaiting` more
 * in line. Returns false, without running the task, when the line is full.
 * A task frees its place when it settles, whether or not it succeeded, and
 * handles its own errors: what it rejects with is ignored.
 *
 * Small enough not to need a dependency, and the usual one (`p-limit`)
 * doesn't limit how many wait.
 */
export function createLimiter(maxActive: number, maxWaiting: number) {
  let active = 0;
  const waiting: (() => void)[] = [];

  function start(task: () => Promise<void>, done: () => void) {
    active++;
    task()
      .catch(() => {})
      .finally(() => {
        active--;
        done();
        waiting.shift()?.();
      });
  }

  return {
    async run(task: () => Promise<void>): Promise<boolean> {
      if (active >= maxActive && waiting.length >= maxWaiting) return false;
      await new Promise<void>((resolve) => {
        if (active < maxActive) start(task, resolve);
        else waiting.push(() => start(task, resolve));
      });
      return true;
    },
  };
}
