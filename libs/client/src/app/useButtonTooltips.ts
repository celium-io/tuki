import { useEffect } from "react";

const buttons = 'button, [role="button"]';

// Delegate once so buttons in portals and virtualized rows need no wrappers or listeners.
export function useButtonTooltips() {
  useEffect(() => {
    const tooltip = document.createElement("div");
    tooltip.id = "button-tooltip";
    tooltip.role = "tooltip";
    const content = document.createElement("span");
    tooltip.append(content);
    let owner: HTMLElement | undefined;
    let timer: number | undefined;
    const size = new ResizeObserver(() => {
      if (!owner?.getClientRects().length) hide();
    });

    // Native hints can start before our delay and come back after Escape. Block
    // them for the pointer's whole stay, independently of keyboard focus.
    const titles = new Map<Element, string | null>();
    let hover: { button: Element; target: Element } | undefined;
    const changes = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "title" && record.target instanceof Element)
          titles.delete(record.target);
      }
      if (hover && !hover.button.contains(hover.target)) hover.target = hover.button;
      observe();
      if (owner && tooltip.isConnected) show(owner);
    });
    function observe() {
      changes.disconnect();
      if (hover) {
        const { button, target } = hover;
        // A nested label can have its own hint. An empty title on the
        // button also cuts off an inherited title without changing its parent.
        for (let node: Element | null = target; node; node = node.parentElement) {
          const value = node.getAttribute("title");
          if (
            value ||
            (node === button && value === null && node.parentElement?.closest("[title]"))
          ) {
            titles.set(node, value);
            node.setAttribute("title", "");
          }
          if (node === button) break;
        }
        changes.observe(button, { subtree: true, childList: true, attributeFilter: ["title"] });
        if (!button.hasAttribute("title")) {
          for (let parent = button.parentElement; parent; parent = parent.parentElement)
            changes.observe(parent, { attributeFilter: ["title"] });
        }
      }
      if (owner) {
        changes.observe(owner, {
          subtree: true,
          attributeFilter: ["title", "data-tooltip", "aria-label"],
          childList: true,
          characterData: true,
        });
      }
    }
    function release() {
      changes.disconnect();
      for (const [node, title] of titles) {
        if (node.getAttribute("title") !== "") continue;
        if (title === null) node.removeAttribute("title");
        else node.setAttribute("title", title);
      }
      titles.clear();
      hover = undefined;
      observe();
    }
    function over(event: PointerEvent) {
      if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
      if (hover) release();
      const button = event.target.closest(buttons);
      if (!button) return;
      hover = { button, target: event.target };
      observe();
      if (owner === button && tooltip.isConnected) show(owner);
    }
    function hide() {
      if (!owner) return;
      window.clearTimeout(timer);
      size.disconnect();
      tooltip.remove();
      if (owner.getAttribute("aria-describedby") === tooltip.id) {
        owner.removeAttribute("aria-describedby");
      }
      owner = undefined;
      observe();
    }
    function show(button: HTMLElement) {
      if (!button.getClientRects().length) return hide();
      const label = button.getAttribute("aria-label") || button.innerText;
      const child = hover?.button === button && hover.target.closest("[title]");
      const title = (child && titles.get(child)) || titles.get(button) || button.title;
      const text = (button.dataset.tooltip ?? (title || label)).trim();
      if (!text) return hide();
      if (text === label && button.getAttribute("aria-describedby") === tooltip.id)
        button.removeAttribute("aria-describedby");
      if (
        text !== label &&
        !button.hasAttribute("aria-describedby") &&
        !button.hasAttribute("aria-description")
      ) {
        button.setAttribute("aria-describedby", tooltip.id);
      }
      content.textContent = text;
      tooltip.classList.toggle("quick", button.hasAttribute("data-quick-tooltip"));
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
      observe();
      show(button);
    }
    function enter(event: PointerEvent | FocusEvent) {
      if ("pointerType" in event && (event.pointerType === "touch" || event.buttons)) return;
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>(buttons);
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
      if (button.dataset.tooltip === "") return;
      owner = button;
      observe();
      const quick = button.hasAttribute("data-quick-tooltip");
      timer = window.setTimeout(() => show(button), quick ? 150 : 400);
    }
    function leave(event: PointerEvent | FocusEvent) {
      const target = event.target;
      if (event.type === "pointerout" && hover) release();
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
    document.addEventListener("pointerover", over, options);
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
      release();
    };
  }, []);
}
