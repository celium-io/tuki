// Runs in an isolated world of the inspected page. The page's own scripts can't see
// these variables, and replacing a snapshot invalidates every earlier control ref.
type PageAction =
  | {
      type: "inspect";
      prepare: boolean;
      detail?: {
        key: string;
        revision: string;
        kind: "text" | "selector" | "style";
      };
      x: number;
      y: number;
      key: string;
    }
  | { type: "pageWidth" }
  | { type: "pictureAt"; key: string; x: number; y: number }
  | { type: "savePicture"; key: string }
  | { type: "selection" }
  | { type: "picker"; picker: string; x?: number; y?: number }
  | { type: "choose"; picker: string; value: string }
  | { type: "contains"; text: string }
  | { type: "snapshot"; prefix: string }
  | { type: "find"; text: string; forward?: boolean | null }
  | { type: "scroll"; ref: string | null; left: number; top: number }
  | { type: "focus"; ref: string }
  | { type: "click"; ref: string }
  | { type: "pointer"; ref: string; toRef: string | null }
  | { type: "upload"; ref: string; data: string; name: string; origin: string }
  | { type: "download"; ref: string }
  | { type: "fill"; ref: string; value: string };

// Chromium calls this expression after build.rs strips the types.
// oxlint-disable-next-line no-unused-expressions
(action: PageAction) => {
  type Clip = { left: number; top: number; right: number; bottom: number };
  type Frame = { doc: Document; dx: number; dy: number; clip: Clip };
  type Layer = {
    frame: Frame;
    box: DOMRect;
    zIndex: string;
    pointerEvents: string;
  };
  const world = window as Window & {
    tukiPicture?: {
      key: string;
      image: HTMLImageElement;
      src: string;
      x: number;
      y: number;
      expires: number;
    };
    tukiReview?: {
      revision: string;
      view: string;
      release: () => void;
      layers: Map<Element, Layer>;
      frames: Map<Element, Frame>;
      masks: number[][];
      protectedBoxes: Map<Element | Range, DOMRect>;
      withoutShadow: Element[];
      keys: WeakMap<Element, string>;
    };
    tukiPicker?: {
      id: string;
      element: HTMLSelectElement | HTMLInputElement;
      snapshot: string;
      options?: { element: HTMLOptionElement; value: string; label: string }[];
    };
    tukiControls?: Map<string, HTMLElement>;
    tukiFindStyle?: CSSStyleSheet;
    tukiFind?: { text: string; ranges: Range[]; index: number };
  };
  const blocked = ':disabled, [aria-disabled="true"], input[type="password"]';
  if (action.type === "pictureAt") {
    delete world.tukiPicture;
    const x = action.x * innerWidth,
      y = action.y * innerHeight;
    const image = document.elementFromPoint(x, y);
    if (
      !(image instanceof HTMLImageElement) ||
      image.isContentEditable ||
      !image.complete ||
      !image.naturalWidth ||
      !/^https?:/.test(image.currentSrc)
    )
      return false;
    world.tukiPicture = {
      key: action.key,
      image,
      src: image.currentSrc,
      x,
      y,
      expires: performance.now() + 30000,
    };
    return true;
  }
  if (action.type === "savePicture") {
    const hit = world.tukiPicture;
    if (!hit || hit.key !== action.key) return null;
    delete world.tukiPicture;
    return hit.expires > performance.now() &&
      hit.image === document.elementFromPoint(hit.x, hit.y) &&
      hit.image.currentSrc === hit.src &&
      hit.image.complete &&
      !hit.image.isContentEditable
      ? hit.src
      : null;
  }
  if (action.type === "inspect") {
    const width = innerWidth,
      height = innerHeight;
    if (document.designMode === "on") throw Error("Cannot review an editable document.");
    // A pinch-zoomed viewport does not map to the layout screenshot.
    if (
      visualViewport &&
      (visualViewport.offsetLeft ||
        visualViewport.offsetTop ||
        Math.abs(visualViewport.scale - 1) > 0.001)
    )
      throw Error("Restore the viewport before reviewing.");
    // The desktop guest has no compositor surface behind the review dialog.
    // Invalidate the frozen image on the first change, without copying DOM content.
    const view = JSON.stringify([location.href, width, height, scrollX, scrollY, devicePixelRatio]);
    if (world.tukiReview?.view !== view) {
      world.tukiReview?.release();
      // A property change can trigger CSS layout without a DOM mutation.
      // Bound the initial layout read and refuse hits we could not verify.
      const layers = new Map<Element, Layer>();
      const frames = new Map<Element, Frame>();
      const protectedBoxes = new Map<Element | Range, DOMRect>();
      const withoutShadow: Element[] = [];
      const masks: number[][] = [];
      const observer = new MutationObserver(release);
      const roots: (Document | ShadowRoot)[] = [];
      const expiry = setTimeout(release, 5 * 60_000);
      function release() {
        observer.disconnect();
        clearTimeout(expiry);
        for (const root of roots) {
          root.removeEventListener("scroll", release, true);
          if ("defaultView" in root) root.defaultView?.removeEventListener("pagehide", release);
        }
        if (world.tukiReview?.release === release) delete world.tukiReview;
      }
      let remaining = 4096;
      function visit(frame: Frame, root: Document | ShadowRoot = frame.doc) {
        const { doc, dx, dy, clip } = frame;
        roots.push(root);
        observer.observe(root, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        root.addEventListener("scroll", release, true);
        if (root === doc) doc.defaultView?.addEventListener("pagehide", release);
        const nodes = root === doc ? doc.getElementsByTagName("*") : root.querySelectorAll("*");
        remaining -= nodes.length;
        if (remaining < 0) throw Error("Page too large to review.");
        const fields = new Set(
          root.querySelectorAll(
            "input,textarea,select,option,[contenteditable],[contenteditable] *,[role=textbox],[role=combobox],[role=searchbox],object,embed,frame,canvas,video,output,[role=spinbutton]",
          ),
        );
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i]!;
          const box = node.getBoundingClientRect();
          const left = Math.max(clip.left, dx + box.left);
          const top = Math.max(clip.top, dy + box.top);
          const right = Math.min(clip.right, dx + box.right);
          const bottom = Math.min(clip.bottom, dy + box.bottom);
          // A shadow host can have no box while its inputs paint outside it.
          // Cover the shadow tree without exposing its contents as selectable targets.
          if (node.shadowRoot) visit(frame, node.shadowRoot);
          else withoutShadow.push(node);
          const embedded = root === doc && node.localName === "iframe";
          const sensitive =
            root !== doc || fields.has(node) || node.shadowRoot || node.localName.includes("-");
          if (sensitive || embedded) {
            protectedBoxes.set(node, box);
            // Inline editable content can paint beyond its box or use display:contents.
            if (
              node.matches(
                "[contenteditable],[role=textbox],[role=combobox],[role=searchbox],[role=spinbutton],output",
              )
            ) {
              const range = doc.createRange();
              range.selectNodeContents(node);
              const rect = range.getBoundingClientRect();
              protectedBoxes.set(range, rect);
              if (rect.width && rect.height)
                masks.push([
                  Math.max(0, Math.floor(dx + rect.left)),
                  Math.max(0, Math.floor(dy + rect.top)),
                  Math.max(0, Math.ceil(dx + rect.right)),
                  Math.max(0, Math.ceil(dy + rect.bottom)),
                ]);
            }
            // Include offscreen controls in the snapshot so moving one into view invalidates it.
            if (embedded && right > left && bottom > top) {
              const iframe = node as HTMLIFrameElement;
              const child = iframe.contentDocument;
              const x = dx + box.left + iframe.clientLeft;
              const y = dy + box.top + iframe.clientTop;
              if (
                node.checkVisibility({
                  opacityProperty: true,
                  visibilityProperty: true,
                }) &&
                child &&
                child.designMode !== "on" &&
                child.defaultView &&
                child.readyState === "complete" &&
                child.defaultView.innerWidth === iframe.clientWidth &&
                child.defaultView.innerHeight === iframe.clientHeight &&
                Math.abs(box.width - iframe.offsetWidth) < 1 &&
                Math.abs(box.height - iframe.offsetHeight) < 1 &&
                !transformed(iframe)
              ) {
                const nested = {
                  doc: child,
                  dx: x,
                  dy: y,
                  clip: {
                    left: Math.max(x, left),
                    top: Math.max(y, top),
                    right: Math.min(x + iframe.clientWidth, right),
                    bottom: Math.min(y + iframe.clientHeight, bottom),
                  },
                };
                frames.set(node, nested);
                visit(nested);
              }
            }
            if (!frames.has(node) && right > left && bottom > top)
              masks.push([Math.floor(left), Math.floor(top), Math.ceil(right), Math.ceil(bottom)]);
            if (!frames.has(node)) continue;
          } else if (
            right <= left ||
            bottom <= top ||
            !node.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          )
            continue;
          const { zIndex, pointerEvents } = getComputedStyle(node);
          layers.set(node, { box, zIndex, pointerEvents, frame });
        }
      }
      function transformed(node: Element) {
        for (let parent: Element | null = node; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          if (
            style.transform !== "none" ||
            style.rotate !== "none" ||
            style.scale !== "none" ||
            style.translate !== "none" ||
            (parent === node && (parseFloat(style.paddingLeft) || parseFloat(style.paddingTop)))
          )
            return true;
        }
        return false;
      }
      try {
        visit({
          doc: document,
          dx: 0,
          dy: 0,
          clip: { left: 0, top: 0, right: width, bottom: height },
        });
      } catch (error) {
        release();
        throw error;
      }
      world.tukiReview = {
        revision: action.key,
        view,
        release,
        layers,
        frames,
        masks,
        protectedBoxes,
        withoutShadow,
        keys: new WeakMap<Element, string>(),
      };
    }
    const { revision, keys, layers, frames, masks } = world.tukiReview;
    const replacement = action.key;
    for (const [iframe, frame] of frames) {
      if (
        (iframe as HTMLIFrameElement).contentDocument !== frame.doc ||
        frame.doc.designMode === "on"
      )
        return changed();
    }
    if (action.prepare) {
      // Attaching a shadow root does not notify a document MutationObserver.
      if (world.tukiReview.withoutShadow.some((node) => node.shadowRoot)) return changed();
      for (const [node, box] of world.tukiReview.protectedBoxes) {
        const current = node.getBoundingClientRect();
        if (
          current.x !== box.x ||
          current.y !== box.y ||
          current.width !== box.width ||
          current.height !== box.height
        )
          return changed();
      }
    }
    const surface = action.prepare ? { width, height, masks } : undefined;
    const miss = { revision, element: null, surface };
    const x = action.x * width;
    const y = action.y * height;
    let hit = document.elementFromPoint(x, y);
    while (hit && frames.has(hit)) {
      const frame = frames.get(hit)!;
      hit = frame.doc.elementFromPoint(x - frame.dx, y - frame.dy);
    }
    if (
      !hit ||
      world.tukiReview.protectedBoxes.has(hit) ||
      hit.closest(
        "iframe,frame,object,embed,canvas,video,input,select,textarea,output,[contenteditable],[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton]",
      )
    )
      return miss;
    const node = hit.closest("button, a, [role=button]") ?? hit;
    if (
      node.matches("html, body") ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return miss;
    function changed() {
      world.tukiReview?.release();
      return { revision: replacement, element: null };
    }
    const target = layers.get(node);
    if (!target) return changed();
    // Check the original layers at this point, including one that may have
    // moved behind the new target without changing either rectangle.
    for (const [layer, { box, zIndex, pointerEvents, frame }] of layers) {
      if (
        layer !== node &&
        (x - frame.dx < box.left ||
          x - frame.dx >= box.right ||
          y - frame.dy < box.top ||
          y - frame.dy >= box.bottom)
      )
        continue;
      const current = layer.getBoundingClientRect();
      const style = getComputedStyle(layer);
      if (
        current.x !== box.x ||
        current.y !== box.y ||
        current.width !== box.width ||
        current.height !== box.height ||
        style.zIndex !== zIndex ||
        style.pointerEvents !== pointerEvents ||
        !layer.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      )
        return changed();
    }
    const box = node.getBoundingClientRect();
    const { dx, dy, clip } = target.frame;
    const left = Math.max(Math.ceil(clip.left), Math.floor(box.left + dx));
    const top = Math.max(Math.ceil(clip.top), Math.floor(box.top + dy));
    const right = Math.min(Math.floor(clip.right), Math.ceil(box.right + dx));
    const bottom = Math.min(Math.floor(clip.bottom), Math.ceil(box.bottom + dy));
    if (right <= left || bottom <= top) return miss;
    const key = keys.get(node) ?? action.key;
    keys.set(node, key);
    // Structural positions are scoped to each document. Never use attribute
    // values, including IDs and classes which can contain account identifiers.
    function path(element: Element) {
      const parts: string[] = [];
      for (let current: Element | null = element; current; current = current.parentElement) {
        if (parts.length >= 32) return;
        let index = 1;
        for (
          let sibling = current.previousElementSibling;
          sibling;
          sibling = sibling.previousElementSibling
        )
          index++;
        parts.unshift(current.parentElement ? "*:nth-child(" + index + ")" : ":root");
      }
      const selector = parts.join(" > ");
      return element.ownerDocument.querySelector(selector) === element ? selector : undefined;
    }
    function selectorFor(element: Element) {
      const selectors: string[] = [];
      for (
        let current: Element | null = element;
        current;
        current = current.ownerDocument.defaultView?.frameElement ?? null
      ) {
        const selector = path(current);
        if (!selector) return;
        selectors.unshift(selector);
      }
      const result = selectors.join(" >> frame >> ");
      return result.length <= 1024 ? result : undefined;
    }
    function visibleText(element: Element) {
      const doc = element.ownerDocument;
      const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const range = doc.createRange();
      let text = "";
      let remaining = 256;
      const view = target!.frame;
      for (
        let child = walker.nextNode();
        child && remaining-- && text.length < 200;
        child = walker.nextNode()
      ) {
        const parent = child.parentElement;
        if (
          !parent ||
          parent.closest(
            "input,textarea,select,option,output,script,style,noscript,[contenteditable],[role=textbox],[role=combobox],[role=searchbox],[role=spinbutton],[aria-hidden=true],[hidden]",
          )
        )
          continue;
        if (
          !parent.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          continue;
        const style = getComputedStyle(parent);
        // Text with layout boxes can still be transparent or password-masked.
        // Only accept an opaque computed color in Chromium's canonical RGB form.
        if (
          style.getPropertyValue("-webkit-text-security") !== "none" ||
          !style.color.startsWith("rgb(") ||
          !style.getPropertyValue("-webkit-text-fill-color").startsWith("rgb(") ||
          parseFloat(style.fontSize) < 1
        )
          continue;
        range.selectNodeContents(child);
        const rects = Array.from(range.getClientRects());
        if (
          !rects.length ||
          !rects.every(
            (rect) =>
              rect.width &&
              rect.height &&
              rect.left + view.dx >= left &&
              rect.right + view.dx <= right &&
              rect.top + view.dy >= top &&
              rect.bottom + view.dy <= bottom &&
              parent ===
                doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          )
        )
          continue;
        const part = child.nodeValue?.slice(0, 200).replace(/\s+/g, " ").trim();
        if (part) text += (text ? " " : "") + part;
      }
      return text.slice(0, 200) || undefined;
    }
    const request = action.detail;
    let detail: string | undefined;
    if (request && request.revision === revision && request.key === key) {
      if (request.kind === "style") {
        // Only numeric lengths and solid colors leave the isolated world.
        // Never serialize the style declaration, URLs, generated content or attributes.
        const style = node.ownerDocument.defaultView!.getComputedStyle(node);
        const pixels = (value: string) =>
          /^\d+(\.\d+)?px$/.test(value) ? parseFloat(value) : undefined;
        const color = (value: string) => {
          const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
          return channels
            ? "#" +
                channels
                  .slice(1)
                  .map((channel) => Number(channel).toString(16).padStart(2, "0"))
                  .join("")
            : undefined;
        };
        detail = JSON.stringify({
          fontSize: pixels(style.fontSize),
          paddingTop: pixels(style.paddingTop),
          paddingRight: pixels(style.paddingRight),
          paddingBottom: pixels(style.paddingBottom),
          paddingLeft: pixels(style.paddingLeft),
          borderRadius: pixels(style.borderRadius),
          color: color(style.color),
          backgroundColor: color(style.backgroundColor),
        });
      } else detail = request.kind === "selector" ? selectorFor(node) : visibleText(node);
    }
    const kind = node.matches("button, [role=button]")
      ? "Button"
      : node.matches("a")
        ? "Link"
        : node.matches("img, svg")
          ? "Image"
          : node.matches("h1,h2,h3,h4,h5,h6")
            ? "Heading"
            : "Element";
    return {
      revision,
      surface,
      detail,
      element: { key, kind, width, height, left, top, right, bottom },
    };
  }
  if (action.type === "pageWidth") {
    const root = document.scrollingElement ?? document.documentElement;
    // Content clipped to the left of a right-to-left layout can be absent
    // from scrollWidth. A fixed viewport declaration still gives its width.
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport" i]');
    const declared = Number(viewport?.content.match(/(?:^|[,;\s])width\s*=\s*(\d+)\b/i)?.[1] ?? 0);
    let width = Math.max(root.scrollWidth, Number.isFinite(declared) ? declared : 0);
    // A nested RTL block can overflow to the left even with device-width.
    // Look through visible layout boxes, skipping clipped carousels and
    // independent scroll areas. Bound the work on very large pages.
    const boxes = [root];
    for (const box of boxes) {
      if (box !== root) {
        const style = getComputedStyle(box);
        if (style.overflowX !== "visible" || style.display === "none") continue;
        if (style.direction === "rtl" && box.scrollWidth > box.clientWidth) {
          const rect = box.getBoundingClientRect();
          if (rect.right <= 0 || rect.left >= root.clientWidth) continue;
          // The content ends at the container's inner right edge. A margin
          // can clip its left edge even when the content alone would fit.
          const right = rect.left + box.clientLeft + box.clientWidth;
          const inset = Math.ceil(root.clientWidth - right);
          width = Math.max(width, box.scrollWidth + inset);
        }
      }
      for (const child of box.children) {
        if (boxes.length >= 2000) break;
        boxes.push(child);
      }
    }
    return width > root.clientWidth ? width + innerWidth - root.clientWidth : 0;
  }
  if (action.type === "selection") {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      if (field.type === "password" || field.selectionStart === null || field.selectionEnd === null)
        return "";
      return field.value.slice(field.selectionStart, field.selectionEnd).slice(0, 65536);
    }
    return String(getSelection() ?? "").slice(0, 65536);
  }

  function describe(field: HTMLSelectElement | HTMLInputElement) {
    if (
      !field.isConnected ||
      field.matches(blocked) ||
      !field.checkVisibility({ visibilityProperty: true })
    )
      return;
    if (field instanceof HTMLSelectElement) {
      if (field.multiple || field.size > 1 || field.options.length > 2000) return;
      return {
        kind: "select",
        selected: field.selectedIndex,
        options: Array.from(field.options, (o) => ({
          label: o.label.slice(0, 256),
          disabled: o.matches(":disabled"),
        })),
      };
    }
    if (field.readOnly) return;
    if (field.type === "date")
      return {
        kind: "date",
        value: field.value,
        min: field.min.slice(0, 32),
        max: field.max.slice(0, 32),
        step: field.step.slice(0, 32),
      };
    if (field.type === "color") return { kind: "color", value: field.value };
    return;
  }
  if (action.type === "picker") {
    const hit =
      action.x === undefined || action.y === undefined
        ? document.activeElement
        : document.elementFromPoint(action.x, action.y);
    const field = hit?.closest("label")?.control ?? hit;
    if (!(field instanceof HTMLSelectElement || field instanceof HTMLInputElement)) return null;
    const control = describe(field);
    if (!control) return null;
    field.focus({ preventScroll: true });
    world.tukiPicker = {
      id: action.picker,
      element: field,
      snapshot: JSON.stringify(control),
      // Keep option identity and unabridged content private to this world.
      options:
        field instanceof HTMLSelectElement
          ? Array.from(field.options, (element) => ({
              element,
              value: element.value,
              label: element.label,
            }))
          : undefined,
    };
    return control;
  }
  if (action.type === "choose") {
    const picker = world.tukiPicker;
    if (
      !picker ||
      picker.id !== action.picker ||
      picker.options?.some(
        ({ element, value, label }, index) =>
          element.index !== index ||
          !element.isConnected ||
          element.value !== value ||
          element.label !== label ||
          !(picker.element instanceof HTMLSelectElement) ||
          picker.element.options[index] !== element,
      ) ||
      picker.snapshot !== JSON.stringify(describe(picker.element))
    )
      throw Error("The page control changed. Choose again.");
    delete world.tukiPicker;
    const field = picker.element;
    if (field instanceof HTMLSelectElement) {
      const index = Number(action.value);
      const option = field.options[index];
      if (!option || option.matches(":disabled")) throw Error("Choose an available option.");
      field.selectedIndex = index;
    } else {
      if (field.type !== "date" && field.type !== "color") throw Error("Choose a date or color.");
      const previous = field.value;
      field.value = action.value;
      if (field.value !== action.value || !field.validity.valid) {
        field.value = previous;
        throw Error("Choose a valid value.");
      }
    }
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return null;
  }
  if (action.type === "contains") return (document.body?.innerText ?? "").includes(action.text);
  if (action.type === "snapshot") {
    const elements = document.querySelectorAll<HTMLElement>(
      'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [draggable=true], [tabindex], [role="option"]',
    );
    const controls = [];
    const refs = (world.tukiControls = new Map<string, HTMLElement>());
    for (const element of elements) {
      if (controls.length === 120) break;
      if (!element.checkVisibility({ visibilityProperty: true }) || element.matches(blocked))
        continue;
      const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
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
      const name = element.getAttribute("aria-label") || label || element.title || "";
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
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, world.tukiFindStyle];
    }
    if (!action.text) {
      highlights.delete("tuki-find");
      highlights.delete("tuki-find-current");
      world.tukiFind = undefined;
      return { current: 0, count: 0 };
    }
    let search = world.tukiFind;
    if (!search || search.text !== action.text || action.forward === undefined) {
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
            return parent.checkVisibility() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          },
        },
      );
      for (let node = walker.nextNode(); node && ranges.length < 1000; node = walker.nextNode()) {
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
      action.forward === false ? (search.index - 1 + count) % count : (search.index + 1) % count;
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
      throw new Error("The control is no longer available. Take a new snapshot.");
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
  if (action.type === "download") {
    if (!(element instanceof HTMLAnchorElement) || element.origin !== location.origin)
      throw new Error("Choose a link on the same site.");
    return element.href;
  }
  element.scrollIntoView({ block: "nearest", behavior: "instant" });
  if (action.type === "upload") {
    if (
      location.origin !== action.origin ||
      !(element instanceof HTMLInputElement) ||
      element.type !== "file" ||
      element.webkitdirectory
    ) {
      throw new Error("Choose a single file input.");
    }
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.fromBase64(action.data)], action.name));
    element.files = files.files;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return null;
  }
  if (element.matches('input[type="file"]')) throw new Error("Use upload for a file input.");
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
    return [center(element), action.toRef == null ? null : center(control(action.toRef))];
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
        ["text", "email", "search", "tel", "url", "number"].includes(element.type))) &&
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
