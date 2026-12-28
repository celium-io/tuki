export function focusPrompt(secondary = false) {
  requestAnimationFrame(() =>
    document.getElementById(secondary ? "side-prompt" : "prompt")?.focus(),
  );
}

// Radix restores focus after unmount. A new target may already be receiving input.
export function preserveNewFocus(event: Event) {
  if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
}
