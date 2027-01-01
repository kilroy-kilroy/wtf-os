import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftConflict, createDraftSaver, type SaveStatus } from './draft-saver';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(save: (draft: string, opts: { keepalive: boolean; seq: number }) => Promise<void> = async () => {}) {
  const spy = vi.fn(save);
  const statuses: SaveStatus[] = [];
  const saver = createDraftSaver<string>({ save: spy, onStatus: (s) => statuses.push(s), delayMs: 100, retryMs: 500 });
  return { saver, spy, statuses, drafts: () => spy.mock.calls.map((c) => c[0]) };
}

describe('createDraftSaver', () => {
  it('saves once, with the latest draft, after typing pauses', async () => {
    const { saver, drafts, statuses } = setup();
    saver.update('a');
    await vi.advanceTimersByTimeAsync(50);
    saver.update('ab');
    await vi.advanceTimersByTimeAsync(99);
    expect(drafts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(drafts()).toEqual(['ab']);
    expect(statuses.at(-1)).toBe('saved');
    saver.update('abc');
    expect(statuses.at(-1)).toBe('saving');
  });

  it('never overlaps saves, and saves edits made during one', async () => {
    let finish = () => {};
    const { saver, drafts, statuses } = setup(() => new Promise<void>((r) => { finish = r; }));
    saver.update('a');
    await vi.advanceTimersByTimeAsync(100);
    saver.update('b');
    await vi.advanceTimersByTimeAsync(1000);
    expect(drafts()).toEqual(['a']);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(drafts()).toEqual(['a', 'b']);
    expect(statuses).not.toContain('saved');
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toBe('saved');
  });

  it('retries a failed save', async () => {
    let fail = true;
    const { saver, drafts, statuses } = setup(async () => { if (fail) throw new Error('offline'); });
    saver.update('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(statuses.at(-1)).toBe('error');
    fail = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(drafts()).toEqual(['a', 'a']);
    expect(statuses.at(-1)).toBe('saved');
  });

  it('flush sends unsaved work immediately, even during a save', async () => {
    const { saver, spy } = setup(() => new Promise<void>(() => {}));
    await saver.flush();
    expect(spy).not.toHaveBeenCalled();
    saver.update('a');
    await vi.advanceTimersByTimeAsync(100);
    saver.update('b');
    void saver.flush();
    expect(spy).toHaveBeenLastCalledWith('b', { keepalive: true, seq: 2 });
  });

  it('stays quiet while stopped and keeps unsaved work for resume', async () => {
    const { saver, drafts } = setup();
    saver.update('a');
    saver.stop();
    await saver.flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(drafts()).toEqual([]);
    saver.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(drafts()).toEqual(['a']);
  });

  it('keeps the same edit number across a flush and retry', async () => {
    const { saver, spy } = setup(async () => { throw new Error('offline'); });
    saver.update('first');
    saver.update('second');
    await saver.flush();
    await vi.advanceTimersByTimeAsync(600);
    expect(spy.mock.calls.map(([, opts]) => opts.seq)).toEqual([2, 2, 2]);
  });

  it('a conflicting flush stops retries and a late success cannot clear it', async () => {
    let finish = () => {};
    const { saver, statuses, drafts } = setup(async (_, { keepalive }) => {
      if (keepalive) throw new DraftConflict();
      await new Promise<void>((resolve) => { finish = resolve; });
    });
    saver.update('first');
    await vi.advanceTimersByTimeAsync(100);
    saver.update('second');
    await saver.flush();
    finish();
    saver.resume();
    saver.update('third');
    await vi.advanceTimersByTimeAsync(1000);
    await saver.flush();
    expect(statuses.at(-1)).toBe('conflict');
    expect(drafts()).toEqual(['first', 'second']);
  });
});
