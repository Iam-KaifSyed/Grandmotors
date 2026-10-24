import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { createChangeGuard } from './changeGuard';

describe('createChangeGuard', () => {
  it('calls callback only when value changes', () => {
    const cb = vi.fn();
    const guard = createChangeGuard<boolean>(false, cb);

    expect(guard(false)).toBe(false);
    expect(cb).not.toHaveBeenCalled();

    expect(guard(true)).toBe(true);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(true);

    expect(guard(true)).toBe(false);
    expect(cb).toHaveBeenCalledTimes(1);

    expect(guard(false)).toBe(true);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb).toHaveBeenCalledWith(false);
  });

  it('works without a callback', () => {
    const guard = createChangeGuard(0);
    expect(guard(0)).toBe(false);
    expect(guard(1)).toBe(true);
    expect(guard(1)).toBe(false);
    expect(guard(2)).toBe(true);
  });

  it('preserves final value and produces exact change count for random boolean sequences', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.array(fc.boolean(), { minLength: 1, maxLength: 100 }), (initial, seq) => {
        let current = initial;
        let changeCount = 0;
        const recorded: boolean[] = [];

        const guard = createChangeGuard(initial, (val) => {
          recorded.push(val);
        });

        for (const item of seq) {
          const expectedChanged = item !== current;
          if (expectedChanged) {
            changeCount++;
            current = item;
          }
          const actualChanged = guard(item);
          expect(actualChanged).toBe(expectedChanged);
        }

        expect(recorded.length).toBe(changeCount);
        if (changeCount > 0) {
          expect(recorded[recorded.length - 1]).toBe(current);
        }
      }),
      { numRuns: 200 }
    );
  });
});
