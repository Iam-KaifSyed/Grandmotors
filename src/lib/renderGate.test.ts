import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRenderGate, renderGate } from './renderGate';

describe('renderGate', () => {
  let gate: ReturnType<typeof createRenderGate>;

  beforeEach(() => {
    gate = createRenderGate();
  });

  it('starts unpaused with empty reasons', () => {
    expect(gate.isPaused()).toBe(false);
    expect(gate.getReasons()).toEqual([]);
  });

  it('pauses when a reason is added and notifies subscribers', () => {
    const subscriber = vi.fn();
    gate.subscribe(subscriber);

    gate.pause('settled');
    expect(gate.isPaused()).toBe(true);
    expect(gate.getReasons()).toEqual(['settled']);
    expect(subscriber).toHaveBeenCalledWith(true);
    expect(subscriber).toHaveBeenCalledTimes(1);

    // Adding same reason again is idempotent
    gate.pause('settled');
    expect(subscriber).toHaveBeenCalledTimes(1);
  });

  it('tracks multiple pause reasons and resumes only when all are cleared', () => {
    const stateSubscriber = vi.fn();
    const wakeSubscriber = vi.fn();
    gate.subscribe(stateSubscriber);
    gate.onWake(wakeSubscriber);

    gate.pause('settled');
    gate.pause('covered');
    expect(gate.isPaused()).toBe(true);
    expect(gate.getReasons()).toContain('settled');
    expect(gate.getReasons()).toContain('covered');
    expect(stateSubscriber).toHaveBeenCalledTimes(1);
    expect(stateSubscriber).toHaveBeenCalledWith(true);

    // Resuming 'settled' leaves 'covered' active
    gate.resume('settled');
    expect(gate.isPaused()).toBe(true);
    expect(gate.getReasons()).toEqual(['covered']);
    expect(wakeSubscriber).not.toHaveBeenCalled();

    // Resuming 'covered' clears all reasons and wakes
    gate.resume('covered');
    expect(gate.isPaused()).toBe(false);
    expect(gate.getReasons()).toEqual([]);
    expect(stateSubscriber).toHaveBeenCalledTimes(2);
    expect(stateSubscriber).toHaveBeenLastCalledWith(false);
    expect(wakeSubscriber).toHaveBeenCalledTimes(1);
  });

  it('requestRender clears settled status and wakes if not covered', () => {
    const wakeSubscriber = vi.fn();
    gate.onWake(wakeSubscriber);

    gate.pause('settled');
    expect(gate.isPaused()).toBe(true);

    gate.requestRender();
    expect(gate.isPaused()).toBe(false);
    expect(gate.getReasons()).toEqual([]);
    expect(wakeSubscriber).toHaveBeenCalledTimes(1);
  });

  it('requestRender does NOT wake if still covered', () => {
    const wakeSubscriber = vi.fn();
    gate.onWake(wakeSubscriber);

    gate.pause('covered');
    gate.pause('settled');

    gate.requestRender();
    // 'settled' cleared, but 'covered' remains
    expect(gate.isPaused()).toBe(true);
    expect(gate.getReasons()).toEqual(['covered']);
    expect(wakeSubscriber).not.toHaveBeenCalled();

    // Now resume 'covered' -> wake subscriber is called
    gate.resume('covered');
    expect(gate.isPaused()).toBe(false);
    expect(wakeSubscriber).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes listeners cleanly', () => {
    const subscriber = vi.fn();
    const unsubscribe = gate.subscribe(subscriber);

    gate.pause('settled');
    expect(subscriber).toHaveBeenCalledTimes(1);

    unsubscribe();
    gate.resume('settled');
    expect(subscriber).toHaveBeenCalledTimes(1);
  });

  it('handles throwing subscribers gracefully without breaking other listeners', () => {
    const errorListener = vi.fn().mockImplementation(() => {
      throw new Error('boom');
    });
    const goodListener = vi.fn();

    gate.subscribe(errorListener);
    gate.subscribe(goodListener);

    expect(() => gate.pause('settled')).not.toThrow();
    expect(goodListener).toHaveBeenCalledWith(true);
  });

  it('app singleton is exported and functional', () => {
    renderGate.reset();
    expect(renderGate.isPaused()).toBe(false);
    renderGate.pause('settled');
    expect(renderGate.isPaused()).toBe(true);
    renderGate.reset();
    expect(renderGate.isPaused()).toBe(false);
  });
});
