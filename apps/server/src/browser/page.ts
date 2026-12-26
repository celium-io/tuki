// Runs in an isolated world of the inspected page. The page's own scripts can't see
// these variables, and replacing a snapshot invalidates every earlier control ref.
type PageAction =
  | { type: "contains"; text: string }
  | { type: "snapshot"; prefix: string }
  | { type: "find"; text: string; forward?: boolean | null }
  | { type: "scroll"; ref: string | null; left: number; top: number }
  | { type: "focus"; ref: string }
  | { type: "click"; ref: string }
  | { type: "pointer"; ref: string; toRef: string | null }
  | { type: "upload"; ref: string; data: string; name: string }
  | { type: "fill"; ref: string; value: string };

(action: PageAction) => {
  const world = window as Window & {
    tukiControls?: Map<string, HTMLElement>;
    tukiFindStyle?: CSSStyleSheet;
    tukiFind?: { text: string; ranges: Range[]; index: number };
  };
  const blocked = ':disabled, [aria-disabled="true"], input[type="password"]';
  if (action.type === "contains")
    return (document.body?.innerText ?? "").includes(action.text);
  if (action.type === "snapshot") {
    const elements = document.querySelectorAll<HTMLElement>(
      'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [draggable=true], [tabindex], [role="option"]',
    );
    const controls = [];
    const refs = (world.tukiControls = new Map<string, HTMLElement>());
    for (const element of elements) {
      if (controls.length === 120) break;
      if (
        !element.checkVisibility({ visibilityProperty: true }) ||
        element.matches(blocked)
      )
        continue;
      const field =
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement;
      const label = field
        ? element.labels?.[0]?.innerText || element.placeholder
        : element.innerText;
      const role =
        element.getAttribute("role") ||
        (element instanceof HTMLAnchorElement
          ? "link"
          : element instanceof HTMLSelectElement
            ? "select"
            : field
              ? element.type
              : "button");
      const name =
        element.getAttribute("aria-label") || label || element.title || "";
      const ref = action.prefix + "-" + (refs.size + 1);
      refs.set(ref, element);
      controls.push({
        ref,
        role: role.slice(0, 60),
        name: name.trim().slice(0, 240),
      });
    }
    return { text: (document.body?.innerText ?? "").slice(0, 32000), controls };
  }

  if (action.type === "find") {
    const highlights = globalThis.CSS?.highlights;
    if (!highlights) throw new Error("Find is not supported on this page.");
    if (!world.tukiFindStyle) {
      world.tukiFindStyle = new CSSStyleSheet();
      world.tukiFindStyle.replaceSync(
        "::highlight(tuki-find){background:#ffe36e;color:#000}::highlight(tuki-find-current){background:#ff9632;color:#000}",
      );
      document.adoptedStyleSheets = [
        ...document.adoptedStyleSheets,
        world.tukiFindStyle,
      ];
    }
    if (!action.text) {
      highlights.delete("tuki-find");
      highlights.delete("tuki-find-current");
      world.tukiFind = undefined;
      return { current: 0, count: 0 };
    }
    let search = world.tukiFind;
    if (
      !search ||
      search.text !== action.text ||
      action.forward === undefined
    ) {
      const needle = action.text.toLocaleLowerCase();
      const ranges = [];
      const walker = document.createTreeWalker(
        document.body ?? document.documentElement,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const parent = node.parentElement;
            if (!parent || parent.closest("script, style, noscript, template"))
              return NodeFilter.FILTER_REJECT;
            return parent.checkVisibility()
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_REJECT;
          },
        },
      );
      for (
        let node = walker.nextNode();
        node && ranges.length < 1000;
        node = walker.nextNode()
      ) {
        const haystack = (node as Text).data.toLocaleLowerCase();
        for (
          let at = haystack.indexOf(needle);
          at !== -1 && ranges.length < 1000;
          at = haystack.indexOf(needle, at + needle.length)
        ) {
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          ranges.push(range);
        }
      }
      search = world.tukiFind = { text: action.text, ranges, index: -1 };
    }
    const count = search.ranges.length;
    if (!count) {
      highlights.delete("tuki-find");
      highlights.delete("tuki-find-current");
      return { current: 0, count: 0 };
    }
    search.index =
      action.forward === false
        ? (search.index - 1 + count) % count
        : (search.index + 1) % count;
    const current = search.ranges[search.index]!;
    highlights.set("tuki-find", new Highlight(...search.ranges));
    highlights.set("tuki-find-current", new Highlight(current));
    current.startContainer.parentElement?.scrollIntoView({
      block: "center",
      inline: "nearest",
    });
    return { current: search.index + 1, count };
  }

  function control(ref: string) {
    const element = world.tukiControls?.get(ref);
    if (
      !element?.isConnected ||
      !element.checkVisibility({ visibilityProperty: true }) ||
      element.matches(blocked)
    ) {
      throw new Error(
        "The control is no longer available. Take a new snapshot.",
      );
    }
    return element;
  }
  if (action.type === "scroll") {
    const target = action.ref == null ? window : control(action.ref);
    target.scrollBy({
      left: action.left,
      top: action.top,
      behavior: "instant",
    });
    return null;
  }
  const element = control(action.ref);
  element.scrollIntoView({ block: "nearest", behavior: "instant" });
  if (action.type === "upload") {
    if (
      !(element instanceof HTMLInputElement) ||
      element.type !== "file" ||
      element.webkitdirectory
    ) {
      throw new Error("Choose a single file input.");
    }
    const files = new DataTransfer();
    files.items.add(
      new File([Uint8Array.fromBase64(action.data)], action.name),
    );
    element.files = files.files;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return null;
  }
  if (element.matches('input[type="file"]'))
    throw new Error("Use upload for a file input.");
  if (action.type === "focus") {
    element.focus();
    if (document.activeElement !== element)
      throw new Error("This control cannot receive keyboard input.");
    return null;
  }
  if (action.type === "pointer") {
    const center = (target: HTMLElement) => {
      const rect = target.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (!target.contains(document.elementFromPoint(x, y))) {
        throw new Error("The control is obscured or outside the viewport.");
      }
      return [x, y];
    };
    return [
      center(element),
      action.toRef == null ? null : center(control(action.toRef)),
    ];
  }
  if (action.type === "click") {
    element.click();
    return null;
  }
  if (element instanceof HTMLSelectElement) {
    const option = [...element.options].find(
      (o) => o.value === action.value || o.label === action.value,
    );
    if (!option) throw new Error("Choose one of the listed options.");
    element.value = option.value;
  } else if (
    (element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement &&
        ["text", "email", "search", "tel", "url", "number"].includes(
          element.type,
        ))) &&
    !element.readOnly
  ) {
    element.focus();
    element.value = action.value;
  } else {
    throw new Error("Choose an editable text field or a select.");
  }
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return null;
};
