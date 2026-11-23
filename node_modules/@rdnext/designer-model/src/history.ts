/** Undo/redo over immutable snapshots. Consecutive edits with the same `coalesceKey` (a drag, typing in one field) merge into one step. */
export interface History<T> { past: T[]; present: T; future: T[]; key?: string; at?: number }

export const MAX_HISTORY = 200;
const COALESCE_MS = 1000;

export function createHistory<T>(initial: T): History<T> { return { past: [], present: initial, future: [] }; }

export function commit<T>(h: History<T>, next: T, coalesceKey?: string, now = Date.now()): History<T> {
  if (Object.is(next, h.present)) return h;
  const merge = coalesceKey !== undefined && h.key === coalesceKey && h.at !== undefined && now - h.at < COALESCE_MS && h.past.length > 0;
  const past = merge ? h.past : [...h.past, h.present].slice(-MAX_HISTORY);
  return { past, present: next, future: [], key: coalesceKey, at: now };
}

/** Replace the present without recording history (live drag preview, loading). */
export function replace<T>(h: History<T>, next: T): History<T> { return { ...h, present: next }; }

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future] };
}
export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) };
}
export const canUndo = <T,>(h: History<T>) => h.past.length > 0;
export const canRedo = <T,>(h: History<T>) => h.future.length > 0;
