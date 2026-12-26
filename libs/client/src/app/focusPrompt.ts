export function focusPrompt(secondary = false) {
  requestAnimationFrame(() =>
    document.getElementById(secondary ? "side-prompt" : "prompt")?.focus(),
  );
}
