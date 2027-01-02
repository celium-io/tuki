export function matchOffsets(text: string, needle: string, locale?: string) {
  const lower = text.toLocaleLowerCase(locale);
  return offsets(text, lower, lower.indexOf(needle), needle, locale);
}

function offsets(text: string, lower: string, start: number, needle: string, locale?: string) {
  if (start < 0) return;
  const end = start + needle.length;
  if (lower.length === text.length) return { start, end };

  // Lowercasing can expand İ or remove a combining dot. DOM ranges use
  // offsets in the original text, including when only part of a letter matches.
  let offset = 0;
  let originalStart = 0;
  for (const { segment, index } of new Intl.Segmenter().segment(text)) {
    if (offset <= start) originalStart = index;
    offset += segment.toLocaleLowerCase(locale).length;
    if (offset >= end) return { start: originalStart, end: index + segment.length };
  }
}

// A virtual row can be taller than the viewport. Locate rendered text
// after Markdown mounts, including matches split across syntax spans.
export type SearchHit = { text: string; occurrence: number; source?: boolean; detail?: string };
function findRanges(root: HTMLElement, { text: needle, occurrence }: SearchHit) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  const sections = root.matches("ol.plan")
    ? "li"
    : root.querySelector("details") && "summary,details";
  let section: Element | null = null;
  const gaps = new Set<number>();
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const decoration = node.parentElement?.closest(
      "button,.code-header,[data-link-destination],[data-search-boundary],sup,.footnotes > h2",
    );
    if (decoration) {
      // A generated label separates words. A destination added beside an
      // existing link label must leave the surrounding phrase intact.
      if (decoration.matches("sup,h2,[data-search-boundary]")) text += "\n";
      gaps.add(nodes.length);
      continue;
    }
    if (sections) {
      const next = node.parentElement?.closest(sections) ?? null;
      if (next !== section) text += "\n";
      section = next;
    }
    nodes.push({ node: node as Text, start: text.length });
    text += node.textContent;
  }
  const lower = text.toLocaleLowerCase();
  const limit = lower.length === text.length ? 500 : 0;
  let index = 0;
  function point(position: number) {
    while (index + 1 < nodes.length && nodes[index + 1]!.start <= position) index++;
    const { node, start } = nodes[index]!;
    return [node, position - start] as const;
  }
  const active: Range[] = [];
  const others: Range[] = [];
  let ordinal = 0;
  for (
    let at = lower.indexOf(needle);
    at >= 0;
    at = lower.indexOf(needle, at + needle.length), ordinal++
  ) {
    // Bound DOM work for common queries in very long code blocks.
    if (ordinal !== occurrence && others.length >= limit) continue;
    const match = offsets(text, lower, at, needle);
    if (!match) continue;
    const ranges = ordinal === occurrence ? active : others;
    let range = new Range();
    range.setStart(...point(match.start));
    const first = index;
    const [end, last] = point(match.end - 1);
    // A companion can show a destination after the link label. Keep it
    // copyable but highlight only the words that form the matching phrase.
    for (let i = first + 1; i <= index; i++) {
      if (!gaps.has(i)) continue;
      const previous = nodes[i - 1]!.node;
      range.setEnd(previous, previous.length);
      ranges.push(range);
      range = new Range();
      range.setStart(nodes[i]!.node, 0);
    }
    range.setEnd(end, last + 1);
    ranges.push(range);
  }
  return { active, others };
}

export function openDisclosures(target: Element | null, root: Element) {
  let disclosure = target?.closest("details");
  while (disclosure && root.contains(disclosure)) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest("details");
  }
}

export function revealMatch(hit: SearchHit, showSource?: () => void) {
  return (root: HTMLElement | null) => {
    if (!root) return;
    const { active, others } = findRanges(root, hit);
    const range = active[0];
    // Generated labels (such as the footnotes heading) can change the
    // rendered count. Keep a valid range even when the source differs.
    if (!range) return showSource?.();
    openDisclosures(range.startContainer.parentElement, root);
    const highlights = CSS.highlights;
    if (highlights) {
      highlights.set("thread-others", new Highlight(...others));
      highlights.set("thread-match", new Highlight(...active));
    }
    const frame = requestAnimationFrame(() => {
      const container = root.closest(".transcript-scroll");
      if (!container) return;
      const inner = range.startContainer.parentElement?.closest("pre,.table-scroll");
      for (const box of [inner, container]) {
        if (!box) continue;
        const bounds = box.getBoundingClientRect();
        const hit = range.getBoundingClientRect();
        if (hit.top < bounds.top || hit.bottom > bounds.bottom)
          box.scrollTop += hit.top - bounds.top - (box.clientHeight - hit.height) / 2;
        if (hit.left < bounds.left || hit.right > bounds.right)
          box.scrollLeft += hit.left - bounds.left - (box.clientWidth - hit.width) / 2;
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      highlights?.delete("thread-match");
      highlights?.delete("thread-others");
    };
  };
}
