export interface Bounds { left: number; top: number; right: number; bottom: number }

/** Position relative to the target, centered in its currently visible intersection. */
export function visibleCenter(target: Bounds, clips: Bounds[]): { left: number; top: number } | null {
  const left = Math.max(target.left, ...clips.map((box) => box.left));
  const top = Math.max(target.top, ...clips.map((box) => box.top));
  const right = Math.min(target.right, ...clips.map((box) => box.right));
  const bottom = Math.min(target.bottom, ...clips.map((box) => box.bottom));
  if (right <= left || bottom <= top) return null;
  return { left: (left + right) / 2 - target.left, top: (top + bottom) / 2 - target.top };
}
