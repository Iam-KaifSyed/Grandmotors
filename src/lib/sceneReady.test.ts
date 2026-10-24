/**
 * Scene-ready signal (Change 6a).
 *
 * **Validates: Requirements 2.5, 3.11**
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSceneReady } from './sceneReady';

afterEach(() => {
  vi.useRealTimers();
});

describe('sceneReady', () => {
  it('starts cold and becomes warm once', () => {
    let t = 100;
    const s = createSceneReady(() => t);
    expect(s.isWarm()).toBe(false);
    expect(s.info()).toBeNull();

    expect(s.markWarm('compiled', { parallelCompile: true, programs: 19 })).toBe(true);
    expect(s.isWarm()).toBe(true);
    expect(s.info()).toEqual({ reason: 'compiled', at: 100, parallelCompile: true, programs: 19 });

    t = 200;
    expect(s.markWarm('timeout')).toBe(false); // idempotent: first call wins
    expect(s.info()).toEqual({ reason: 'compiled', at: 100, parallelCompile: true, programs: 19 });
  });

  it('notifies subscribers exactly once, and late subscribers immediately', () => {
    const s = createSceneReady(() => 0);
    const early = vi.fn();
    s.onWarm(early);
    expect(early).not.toHaveBeenCalled();

    s.markWarm('error');
    s.markWarm('compiled');
    expect(early).toHaveBeenCalledTimes(1);
    expect(early.mock.calls[0]![0].reason).toBe('error');

    const late = vi.fn();
    s.onWarm(late);
    expect(late).toHaveBeenCalledTimes(1); // synchronously
    expect(late.mock.calls[0]![0].reason).toBe('error');
  });

  it('unsubscribe prevents the callback', () => {
    const s = createSceneReady();
    const cb = vi.fn();
    const off = s.onWarm(cb);
    off();
    s.markWarm('compiled');
    expect(cb).not.toHaveBeenCalled();
  });

  it('a throwing subscriber does not block the others', () => {
    const s = createSceneReady();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const after = vi.fn();
    s.onWarm(() => {
      throw new Error('boom');
    });
    s.onWarm(after);
    s.markWarm('compiled');
    expect(after).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('whenWarm resolves with the info, also for late callers', async () => {
    const s = createSceneReady(() => 5);
    const p = s.whenWarm(1000);
    s.markWarm('unsupported');
    await expect(p).resolves.toMatchObject({ reason: 'unsupported', at: 5 });
    await expect(s.whenWarm(1000)).resolves.toMatchObject({ reason: 'unsupported' });
  });

  it('whenWarm falls back to null after the timeout', async () => {
    vi.useFakeTimers();
    const s = createSceneReady();
    const p = s.whenWarm(7000);
    let settled: unknown = 'pending';
    p.then((v) => (settled = v));

    await vi.advanceTimersByTimeAsync(6999);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBeNull();

    // A later markWarm does not throw or resurrect the timed-out waiter.
    expect(s.markWarm('compiled')).toBe(true);
  });
});

describe('sceneReady intro-done signal', () => {
  it('starts not done; markIntroDone is idempotent and independent of warm', () => {
    const s = createSceneReady();
    expect(s.isIntroDone()).toBe(false);
    expect(s.markIntroDone()).toBe(true);
    expect(s.markIntroDone()).toBe(false);
    expect(s.isIntroDone()).toBe(true);
    expect(s.isWarm()).toBe(false);
  });

  it('notifies subscribers once, and late subscribers immediately', () => {
    const s = createSceneReady();
    const early = vi.fn();
    s.onIntroDone(early);
    expect(early).not.toHaveBeenCalled();
    s.markIntroDone();
    s.markIntroDone();
    expect(early).toHaveBeenCalledTimes(1);

    const late = vi.fn();
    s.onIntroDone(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe prevents the callback', () => {
    const s = createSceneReady();
    const cb = vi.fn();
    s.onIntroDone(cb)();
    s.markIntroDone();
    expect(cb).not.toHaveBeenCalled();
  });

  it('a throwing subscriber does not block the others', () => {
    const s = createSceneReady();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const after = vi.fn();
    s.onIntroDone(() => {
      throw new Error('boom');
    });
    s.onIntroDone(after);
    expect(s.markIntroDone()).toBe(true);
    expect(after).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
