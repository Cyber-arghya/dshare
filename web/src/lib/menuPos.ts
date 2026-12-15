export function clampFixedMenuPosition(
  el: HTMLElement | null,
  rawX: number,
  rawY: number,
  margin = 8
): { left: number; top: number } {
  if (typeof window === "undefined") return { left: rawX, top: rawY };
  const width = el?.getBoundingClientRect().width || 200;
  const height = el?.getBoundingClientRect().height || 340;
  const maxX = Math.max(margin, window.innerWidth - width - margin);
  const maxY = Math.max(margin, window.innerHeight - height - margin);
  return {
    left: Math.min(Math.max(margin, rawX), maxX),
    top: Math.min(Math.max(margin, rawY), maxY),
  };
}
