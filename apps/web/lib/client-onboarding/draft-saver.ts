export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

interface Options<T> {
  save: (draft: T, opts: { keepalive: boolean }) => Promise<void>;
  onStatus?: (status: SaveStatus) => void;
  delayMs?: number;
  retryMs?: number;
}

/**
 * Debounced autosave. Saves run one at a time, so an older draft can't land on
 * top of a newer one, and a failed save is retried until it goes through.
 */
export function createDraftSaver<T>({ save, onStatus, delayMs = 800, retryMs = 5000 }: Options<T>) {
  let pending: { draft: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let stopped = false;

  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }

  async function run() {
    if (timer) clearTimeout(timer);
    timer = null;
    // An in-flight save picks up whatever is pending when it finishes.
    if (stopped || !pending || inFlight) return;

    const current = pending;
    pending = null;
    inFlight = true;
    onStatus?.('saving');
    let ok = true;
    try {
      await save(current.draft, { keepalive: false });
    } catch {
      ok = false;
    }
    inFlight = false;
    if (!ok) pending = pending ?? current;
    if (stopped) return;

    if (!ok) {
      onStatus?.('error');
      schedule(retryMs);
    } else if (pending) {
      if (!timer) schedule(0);
    } else {
      onStatus?.('saved');
    }
  }

  return {
    update(draft: T) {
      pending = { draft };
      if (stopped) return;
      // Right away, so the page never says "saved" about an edit still waiting.
      onStatus?.('saving');
      schedule(delayMs);
    },
    /**
     * The tab is being hidden or closed: send unsaved work now, even if a save is
     * running. It stays pending, so if the page survives the normal save repeats
     * it and the newest draft always ends up last.
     */
    async flush() {
      if (stopped || !pending) return;
      await save(pending.draft, { keepalive: true }).catch(() => {});
    },
    /** Pause saving while the form is submitted. */
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    /** Pick saving back up, e.g. after a failed submit. */
    resume() {
      stopped = false;
      if (pending) schedule(0);
    },
  };
}
