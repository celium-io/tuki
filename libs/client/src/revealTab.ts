// Reveal the whole tab, including its close button, without scrolling the workspace.
export function revealTab(strip: HTMLElement, current: HTMLElement, selector: string) {
  const reveal = () => {
    const bounds = strip.getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    if (rect.left < bounds.left) strip.scrollLeft += rect.left - bounds.left;
    else if (rect.right > bounds.right) strip.scrollLeft += rect.right - bounds.right;
  };
  reveal();
  const resize = new ResizeObserver(reveal);
  resize.observe(strip);
  for (const tab of strip.querySelectorAll(selector)) resize.observe(tab);
  return () => resize.disconnect();
}
