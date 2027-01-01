export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

export class DraftConflict extends Error {}

interface Options<T> {
  save: (draft: T, opts: { keepalive: boolean; seq: number }) => Promise<void>;
  onStatus?: (status: SaveStatus) => void;
  delayMs?: number;
  retryMs?: number;
}

/**
 * Normal writes are serialized. A keepalive can overlap them, so assign
 * sequence numbers on edit (not dispatch) and reuse them for retries.
 */
export function createDraftSaver<T>({ save, onStatus, delayMs = 800, retryMs = 5000 }: Options<T>) {
  let seq = 0;
  let conflicted = false;
  let pending: { draft: T; seq: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let stopped = false;

  function conflict() {
    conflicted = true;
    if (timer) clearTimeout(timer);
    timer = null;
    onStatus?.('conflict');
  }

  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }

  async function run() {
    if (timer) clearTimeout(timer);
    timer = null;
    // An in-flight save picks up whatever is pending when it finishes.
    if (conflicted || stopped || !pending || inFlight) return;

    const current = pending;
    pending = null;
    inFlight = true;
    onStatus?.('saving');
    let ok = true;
    try {
      await save(current.draft, { keepalive: false, seq: current.seq });
    } catch (error) {
      if (error instanceof DraftConflict) conflict();
      ok = false;
    }
    inFlight = false;
    if (!ok) pending = pending ?? current;
    if (stopped || conflicted) return;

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
      if (conflicted) return;
      pending = { draft, seq: ++seq };
      if (stopped) return;
      // Right away, so the page never says "saved" about an edit still waiting.
      onStatus?.('saving');
      schedule(delayMs);
    },
    /**
     * The tab is being hidden or closed: send unsaved work now, even if a save is
     * running. It stays pending, so if the page survives the normal save repeats
     * it. The server ignores older writes and duplicates.
     */
    async flush() {
      if (conflicted || stopped || !pending) return;
      try {
        await save(pending.draft, { keepalive: true, seq: pending.seq });
      } catch (error) {
        if (error instanceof DraftConflict) conflict();
      }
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
      if (!conflicted && pending) schedule(0);
    },
  };
}
