import { useEffect } from "react";

// Delegate once so buttons in portals and virtualized rows need no wrappers or listeners.
export function useButtonTooltips() {
  useEffect(() => {
    const tooltip = document.createElement("div");
    tooltip.id = "button-tooltip";
    tooltip.role = "tooltip";
    const content = document.createElement("span");
    tooltip.append(content);
    let owner: HTMLElement | undefined;
    let title = "";
    let timer: number | undefined;
    const size = new ResizeObserver(() => {
      if (!owner?.getClientRects().length) hide();
    });

    function hide() {
      if (!owner) return;
      window.clearTimeout(timer);
      size.disconnect();
      tooltip.remove();
      if (title && owner.title === "") owner.title = title;
      if (owner.getAttribute("aria-describedby") === tooltip.id) {
        owner.removeAttribute("aria-describedby");
      }
      owner = undefined;
      title = "";
    }
    function show(button: HTMLElement, quick = false) {
      if (!button.getClientRects().length) return hide();
      const label = button.getAttribute("aria-label") || button.innerText;
      title = button.title;
      const text = (button.dataset.tooltip ?? (title || label)).trim();
      if (!text) return hide();
      // Suppress the native tooltip only while ours is showing.
      if (title) button.title = "";
      if (
        text !== label &&
        !button.hasAttribute("aria-describedby") &&
        !button.hasAttribute("aria-description")
      ) {
        button.setAttribute("aria-describedby", tooltip.id);
      }
      content.textContent = text;
      tooltip.classList.toggle("quick", quick);
      // Everything outside a modal dialog is inert, including a hint in the body.
      (button.closest("dialog[open]") ?? document.body).append(tooltip);
      // A column sets this so a hint does not cover the next button.
      const beside = getComputedStyle(button).getPropertyValue("--tooltip-side") === "right";
      tooltip.style.paddingInline = beside ? "6px 0" : "";
      const rect = button.getBoundingClientRect();
      const { width, height } = tooltip.getBoundingClientRect();
      const left = beside ? rect.right : rect.left + (rect.width - width) / 2;
      const top = beside
        ? rect.top + (rect.height - height) / 2
        : rect.top >= height
          ? rect.top - height
          : rect.bottom;
      tooltip.style.left = Math.max(6, Math.min(left, innerWidth - width - 6)) + "px";
      tooltip.style.top = top + "px";
      size.observe(button);
    }
    // A tap has no hover. Activation also lets keyboard users reopen a dismissed hint.
    function activate(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>("button[data-help]");
      if (!button) return;
      hide();
      owner = button;
      show(button);
    }
    function enter(event: PointerEvent | FocusEvent) {
      if ("pointerType" in event && (event.pointerType === "touch" || event.buttons)) return;
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>('button, [role="button"]');
      if (!button || button === owner) return;
      if (event.type === "focusin") {
        if (!button.matches(":focus-visible")) return;
        // Entering a modal focuses its first control automatically. Keep Escape
        // available to the dialog until the user moves between its controls.
        const dialog = button.closest('dialog[open], [role="dialog"], [role="alertdialog"]');
        if (
          dialog &&
          !(event.relatedTarget instanceof Node && dialog.contains(event.relatedTarget))
        ) {
          hide();
          return;
        }
      }
      hide();
      owner = button;
      const quick = button.hasAttribute("data-quick-tooltip");
      timer = window.setTimeout(() => show(button, quick), quick ? 150 : 400);
    }
    function leave(event: PointerEvent | FocusEvent) {
      const target = event.target;
      if (!(target instanceof Node) || !(owner?.contains(target) || tooltip.contains(target)))
        return;
      const next = event.relatedTarget;
      if (next instanceof Node && (owner?.contains(next) || tooltip.contains(next))) return;
      hide();
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape" && tooltip.isConnected) {
        event.preventDefault();
        event.stopPropagation();
      }
      hide();
    }
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    // Removing a tooltip fires pointerover on whatever was underneath it, even when the
    // pointer has not moved. Only a deliberate move should replace a keyboard hint.
    document.addEventListener("pointermove", enter, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", enter, options);
    document.addEventListener("focusout", leave, options);
    document.addEventListener("pointerdown", hide, options);
    document.addEventListener("click", activate, options);
    document.addEventListener("scroll", hide, options);
    window.addEventListener("keydown", key, options);
    window.addEventListener("blur", hide, options);
    window.addEventListener("resize", hide, options);
    return () => {
      controller.abort();
      hide();
    };
  }, []);
}
