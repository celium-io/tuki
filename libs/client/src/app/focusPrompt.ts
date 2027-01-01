export function sideInputId(threadId: string) {
  return "side-prompt-" + threadId;
}

export function focusPrompt(secondary?: string) {
  requestAnimationFrame(() =>
    document.getElementById(secondary ? sideInputId(secondary) : "prompt")?.focus(),
  );
}

export function visibleComposerButton(inputId: string, selector: string) {
  return (
    [
      inputId,
      "prompt",
      ...Array.from(
        document.querySelectorAll<HTMLTextAreaElement>(".side-view textarea[data-thread]"),
        (el) => el.id,
      ),
    ]
      .map((id) =>
        document
          .getElementById(id)
          ?.closest(".composer-area")
          ?.querySelector<HTMLButtonElement>(selector),
      )
      // A phone-width window shows one chat at a time.
      .find((candidate) => candidate?.checkVisibility())
  );
}

// Radix restores focus after unmount. A new target may already be receiving input.
export function preserveNewFocus(event: Event) {
  if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
}
