/**
 * Pure change guard for state updates and event triggers.
 *
 * Ensures updates only fire when the next value differs from the previous value,
 * eliminating redundant React state updates, layout thrashing, and subscriber churn.
 */

export function createChangeGuard<T>(
  initial: T extends boolean ? boolean : T,
  onChange?: (val: T extends boolean ? boolean : T) => void
): (next: T extends boolean ? boolean : T) => boolean {
  type Val = T extends boolean ? boolean : T;
  let last: Val = initial;
  return (next: Val) => {
    if (next !== last) {
      last = next;
      onChange?.(next);
      return true;
    }
    return false;
  };
}
