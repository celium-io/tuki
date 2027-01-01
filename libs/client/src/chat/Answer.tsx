import { FileActions } from "../workspace/FileActions";
import { fileLocation } from "../workspace/fileTabs";
import { SettingsLink } from "../preferences/SettingsLink";
import { settingsPage, settingsPaths } from "../preferences/settingsPages";
import * as Dialog from "@radix-ui/react-dialog";
import { useColorScheme } from "../preferences/colorScheme";
import { observeDiagram } from "./diagram";
import { useEffect, useId, useState, useMemo, useRef, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type AllowElement, type Components } from "react-markdown";
import { direction } from "direction";
import { toString } from "hast-util-to-string";
import GithubSlugger from "github-slugger";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { ReplyList } from "./ReplySuggestions";
import {
  Expand,
  Minus,
  Plus,
  X,
  CodeXml,
  Workflow,
  MessageSquarePlus,
  Play,
  ListChecks,
} from "lucide-react";
import type { Step, PlanSource } from "./planComments";
import { CopyButton, preview } from "./MessageActions";
import { canOpenWebLinks, WebLink } from "../WebLink";
import { openDisclosures, revealMatch, type SearchHit } from "./revealMatch";
import { formatCallout, inlineMarkup, windowsDestinations } from "./replyMarkup";
import { useHost, type Host } from "../host/host";

function DiagramViewer({ url }: { url: string }) {
  const [zoom, setZoom] = useState<number | null>(100);
  return (
    <Dialog.Root
      onOpenChange={(open) => {
        if (open) setZoom(100);
      }}
    >
      <Dialog.Trigger className="icon" title="Expand diagram" aria-label="Expand diagram">
        <Expand />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog diagram-viewer" aria-describedby={undefined}>
          <header>
            <Dialog.Title>Mermaid diagram</Dialog.Title>
            <button
              className="icon"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoom === null || zoom === 25}
              onClick={() => zoom !== null && setZoom(zoom - 25)}
            >
              <Minus />
            </button>
            <button
              className="soft-btn"
              aria-label="Reset zoom"
              title="Reset zoom"
              onClick={() => setZoom(100)}
            >
              {zoom === null ? "Fit" : zoom + "%"}
            </button>
            <button
              className="icon"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoom === 400}
              onClick={() => setZoom((zoom ?? 100) + 25)}
            >
              <Plus />
            </button>
            <button className="soft-btn" aria-pressed={zoom === null} onClick={() => setZoom(null)}>
              Fit to window
            </button>
            <Dialog.Close className="icon" title="Close diagram" aria-label="Close diagram">
              <X />
            </Dialog.Close>
          </header>
          <div
            className="diagram-pan"
            tabIndex={0}
            role="region"
            aria-label="Diagram"
            data-fit={zoom === null || undefined}
            onPointerDown={(event) => {
              if (event.pointerType === "mouse" && event.button === 0)
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const area = event.currentTarget;
              if (event.pointerType === "mouse" && area.hasPointerCapture(event.pointerId))
                area.scrollBy(-event.movementX, -event.movementY);
            }}
          >
            <img
              draggable={false}
              src={url}
              alt="Mermaid diagram"
              style={{ zoom: (zoom ?? 100) / 100 }}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CodeBlock({
  children,
  html,
  diagram,
}: {
  children: ReactNode;
  html?: boolean;
  diagram?: {
    url?: string | null;
    showSource: boolean;
    toggle: () => void;
    ref: React.RefObject<HTMLElement | null>;
    fail: () => void;
  };
}) {
  const host = useHost();
  const block = useRef<HTMLPreElement>(null);
  const code = () => block.current?.textContent ?? "";
  const [tapped, setTapped] = useState(false);
  const label = diagram?.showSource ? "Show diagram" : "Show source";
  const previewing = diagram && diagram.url !== null && !diagram.showSource;
  return (
    <section
      ref={diagram?.ref}
      className="code-block fenced"
      dir="ltr"
      data-tapped={tapped || undefined}
      onClick={(event) => {
        // Revealing on pointerup can redirect the tap's synthetic click to Run HTML.
        if ((event.target as Element).closest("button")) return;
        const input = event.nativeEvent;
        if (
          input instanceof PointerEvent
            ? input.pointerType === "mouse"
            : matchMedia("(hover: hover)").matches
        )
          return;
        if (!window.getSelection()?.isCollapsed) return;
        event.currentTarget.focus({ preventScroll: true });
        setTapped(!tapped);
      }}
      tabIndex={-1}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setTapped(false);
      }}
    >
      {diagram?.url === null && (
        <span className="diagram-error" role="status" data-search-boundary>
          Couldn’t preview this diagram. The source is below.
        </span>
      )}
      {previewing &&
        (diagram.url ? (
          <img className="diagram" alt="Mermaid diagram" src={diagram.url} onError={diagram.fail} />
        ) : (
          <span className="diagram-pending" data-search-boundary>
            Preparing diagram…
          </span>
        ))}
      <pre ref={block} tabIndex={0} hidden={previewing}>
        {children}
      </pre>
      <div className="code-actions">
        {previewing && diagram.url && <DiagramViewer url={diagram.url} />}
        {diagram?.url && (
          <button className="icon" aria-label={label} title={label} onClick={diagram.toggle}>
            {diagram.showSource ? <Workflow /> : <CodeXml />}
          </button>
        )}
        {host.platform.capabilities.previewHtml && html && (
          <button
            className="icon"
            title="Run HTML"
            aria-label="Run HTML"
            onClick={() => preview(host, code(), "HTML preview")}
          >
            <Play />
          </button>
        )}
        <CopyButton getText={code} />
      </div>
    </section>
  );
}

function Diagram({
  source,
  found,
  children,
}: {
  source: string;
  found: boolean;
  children: ReactNode;
}) {
  const theme = useColorScheme();
  const ref = useRef<HTMLElement>(null);
  const [url, setUrl] = useState<string | null>();
  const [showSource, setShowSource] = useState(found);
  const host = useHost();
  useEffect(() => observeDiagram(ref.current!, host, source, theme, setUrl), [source, theme, host]);
  return (
    <CodeBlock
      diagram={{
        ref,
        url,
        showSource,
        toggle: () => setShowSource(!showSource),
        fail: () => setUrl(null),
      }}
    >
      {children}
    </CodeBlock>
  );
}

function linkUrl(url: string) {
  // Make drive letters and single-file line references paths, never URL schemes.
  if (/^[a-z]:(?:[\\/]|%5c|%2f)/i.test(url)) return "/" + url;
  if (/^[^:/]+:\d+(?::\d+)?$/.test(url)) return "./" + url;
  if (/^file:\/\/\/(?!\/)/i.test(url)) return url;
  return defaultUrlTransform(url);
}

type MarkdownParent = NonNullable<Parameters<AllowElement>[2]>;

// Set direction on the generated elements so IDs, classes and accessibility attributes survive.
// A quote or loose list item needs its first paragraph to inherit its direction. Otherwise
// dir=auto skips that paragraph when choosing which side to place the border or marker on.
function rehypeDirection(prefix: string) {
  const slugs = new GithubSlugger();
  return function visit(parent: MarkdownParent) {
    if (parent.type === "element" && parent.tagName !== "a") {
      for (let i = parent.children.length - 1; i >= 0; i--) {
        const node = parent.children[i]!;
        if (node.type !== "text") continue;
        const files = node.value.includes("file:///");
        if (!files && !/settings/i.test(node.value)) continue;
        const parts: typeof parent.children = [];
        let end = 0;
        function appendLink(index: number, label: string, href: string) {
          parts.push(
            { type: "text", value: value.slice(end, index) },
            {
              type: "element",
              tagName: "a",
              properties: { href },
              children: [{ type: "text", value: label }],
            },
          );
          end = index + label.length;
        }
        const value = node.value;
        function appendText(until: number) {
          const start = end;
          for (const path of settingsPaths(value.slice(start, until))) {
            appendLink(start + path.index, path.text, "#settings/" + path.page);
          }
        }
        if (files) {
          for (const hit of value.matchAll(/\bfile:\/\/\/(?!\/)[^\s<>"')\]]+/g)) {
            appendText(hit.index);
            const href = hit[0].replace(/[.,;:]+$/, "");
            appendLink(hit.index, href, href);
          }
        }
        appendText(value.length);
        if (end)
          parent.children.splice(i, 1, ...parts, { type: "text", value: node.value.slice(end) });
      }
    }
    let inherit =
      parent.type === "element" && (parent.tagName === "li" || parent.tagName === "blockquote");
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      const tag = child.tagName;
      if (/^h[1-6]$/.test(tag) && !child.properties.id)
        child.properties.id = slugs.slug(toString(child));
      if (typeof child.properties.id === "string")
        child.properties.id = prefix + child.properties.id;
      if (tag === "blockquote") {
        const p = child.children.find((node) => node.type === "element");
        const lead = p?.type === "element" && p.tagName === "p" ? p.children[0] : null;
        if (lead?.type === "text") {
          const formatted = formatCallout(lead.value);
          if (formatted) {
            child.properties.className = ["callout"];
            lead.value = formatted;
          }
        }
      }
      if (tag === "input" && child.properties.type === "checkbox") {
        child.properties.ariaLabel = toString(parent).trim() || "Task";
      }
      if (tag === "code" || tag === "pre") {
        child.properties.dir = "ltr";
      } else {
        if (/^(h[1-6]|li|blockquote|td|th)$/.test(tag) || (tag === "p" && !inherit))
          child.properties.dir = "auto";
        visit(child);
      }
      inherit = false;
    }
  };
}

// Only the four formatting tags can cross from raw Markdown into HTML.
function limitedMarkup() {
  return function visit(parent: MarkdownParent) {
    for (const child of parent.children) {
      if (child.type === "element") {
        // Normalize project references before the sanitizer checks URL protocols.
        if (child.tagName === "a" && typeof child.properties.href === "string")
          child.properties.href = linkUrl(child.properties.href);
        if (child.tagName === "img" && typeof child.properties.src === "string")
          child.properties.src = linkUrl(child.properties.src);
        visit(child);
      }
      if (child.type === "raw")
        child.value = child.value.replace(/<(?!\/?(?:details|summary|kbd|sub)>)/gi, "&lt;");
    }
  };
}

function mailAddress(url: string) {
  const encoded = url.slice(7).split("?")[0]!;
  try {
    const address = decodeURIComponent(encoded);
    return /\p{Cc}/u.test(address) ? encoded : address;
  } catch {
    return encoded;
  }
}

// Use the parsed top-level lists so examples in fences, nested lists and quotes stay inert.
function replyActions() {
  return (root: MarkdownParent) => {
    const lists = root.children.filter(
      (child) => child.type === "element" && child.tagName === "ol",
    );
    if (!lists.length) return;
    const last = root.children.findLast((child) => child.type === "element");
    const earlier: number[] = [];
    for (const list of lists) {
      if (list.type !== "element") continue;
      if (list === last) {
        list.properties["data-suggestions"] = true;
        continue;
      }
      for (const item of list.children) {
        if (item.type === "element" && item.tagName === "li" && item.position) {
          const { start, end } = item.position;
          earlier.push(start.line, start.offset!, end.offset!);
        }
      }
    }
    if (earlier.length)
      root.children.push({
        type: "element",
        tagName: "aside",
        properties: { "data-items": earlier },
        children: [],
      });
  };
}

function renderers(
  host: Host,
  prefix: string,
  streaming: boolean | undefined,
  find: SearchHit | undefined,
  onFile?: (path: string) => void,
  onSidebar?: () => void,
): Components {
  function link(url: string | undefined, children: ReactNode, description?: string) {
    if (!url) return children;
    if (url.startsWith("#settings/")) {
      const page = settingsPage(url);
      return page ? <SettingsLink page={page}>{children}</SettingsLink> : children;
    }
    if (url.startsWith("#"))
      return (
        <a
          href={"#" + prefix + url.slice(1)}
          aria-describedby={description && prefix + description}
          onClick={(event) => {
            event.preventDefault();
            try {
              const root = event.currentTarget.closest(".prose");
              // Footnote IDs retain percent escapes. Heading slugs use Unicode.
              const fragment = url.slice(1);
              const target =
                document.getElementById(prefix + fragment) ??
                document.getElementById(prefix + decodeURIComponent(fragment));
              if (target && root?.contains(target)) {
                openDisclosures(target, root);
                target.scrollIntoView({ block: "nearest" });
                target.tabIndex = -1;
                target.focus({ preventScroll: true });
              }
            } catch {
              host.report("Invalid section link.");
            }
          }}
        >
          {children}
        </a>
      );
    if (/^mailto:/i.test(url)) {
      const address = mailAddress(url);
      return (
        <span>
          {children}
          {children !== address && (
            <span data-link-destination>
              {" "}
              <bdi>{address}</bdi>
            </span>
          )}
          <CopyButton getText={() => address} />
        </span>
      );
    }
    const web = /^https?:\/\//i.test(url);
    if (web && canOpenWebLinks())
      return (
        <WebLink href={url} onSidebar={onSidebar}>
          {children}
        </WebLink>
      );
    if (web || !onFile || !host.platform.capabilities.browseProject)
      return (
        <span>
          {children}
          {children !== url && (
            <code dir="ltr" data-link-destination>
              {" "}
              ({url})
            </code>
          )}
        </span>
      );
    let reference: string;
    try {
      reference = decodeURIComponent(url.replace(/^file:\/\//i, ""));
      if (/^[\\/]{2}/.test(reference) || /\p{Cc}/u.test(reference)) throw Error();
      reference = reference.replace(/^\/([A-Za-z]:[\\/])/, "$1");
    } catch {
      return (
        <a
          dir="auto"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            host.report("This file link has an invalid path.");
          }}
        >
          {children}
        </a>
      );
    }
    const state = host.chats.getState();
    const root = state.threads[state.selected]?.workspace;
    const follow = (event: React.MouseEvent) => {
      event.preventDefault();
      onFile(reference);
    };
    return (
      <FileActions root={root ?? ""} {...fileLocation(reference)}>
        <a dir="auto" href="#" onClick={follow}>
          {children}
        </a>
      </FileActions>
    );
  }
  return {
    a: ({ href, children, id, "aria-describedby": description }) => {
      const anchor = link(href, children, description);
      return id ? <span id={id}>{anchor}</span> : anchor;
    },
    // External images load only through an explicit user action.
    img: ({ alt, src }) =>
      link(
        typeof src === "string" ? src : undefined,
        alt || <span data-search-boundary>Image</span>,
      ),
    table: ({ children, node }) => (
      <div
        className="table-scroll"
        dir={node && direction(toString(node)) === "rtl" ? "rtl" : "ltr"}
      >
        <table>{children}</table>
      </div>
    ),
    pre({ node, children }) {
      const code = node?.children[0];
      const classes = code?.type === "element" ? String(code.properties.className) : "";
      const language = classes.match(/language-([\w+#-]+)/)?.[1] ?? "";
      if (!streaming && language.toLowerCase() === "mermaid" && code) {
        const source = toString(code);
        return (
          <Diagram source={source} found={!!find && source.toLocaleLowerCase().includes(find.text)}>
            {children}
          </Diagram>
        );
      }
      return <CodeBlock html={/^html?$/i.test(language)}>{children}</CodeBlock>;
    },
  };
}

/** Keep fenced HTML inert until the user chooses Run HTML. */
export default function Answer({
  text,
  onFile,
  streaming,
  match,
  onComment,
  planSource,
  readOnly,
  onSidebar,
  onSuggestions,
}: {
  onComment?: (step: Step) => void;
  planSource?: PlanSource;
  readOnly?: boolean;
  onSidebar?: () => void;
  onSuggestions?: (items: ReplyList["items"]) => void;
  match?: SearchHit;
  text: string;
  onFile?: (path: string) => void;
  streaming?: boolean;
}) {
  const host = useHost();
  const prefix = useId() + "-";
  const [source, setSource] = useState<SearchHit>();
  // A new occurrence must reveal the source again after Show diagram.
  const find = match && /mermaid/i.test(text) ? match : undefined;
  const components = useMemo(() => {
    const base = renderers(host, prefix, streaming, find, onFile, onSidebar);
    if (readOnly) base.pre = ({ children }) => <pre dir="ltr">{children}</pre>;
    if (onSuggestions && !streaming) {
      base.aside = ({ node }) => {
        const offsets = node?.properties["data-items"];
        if (!Array.isArray(offsets)) return null;
        const items: ReplyList["items"] = [];
        for (let i = 0; i < offsets.length; i += 3) {
          const original = text.slice(Number(offsets[i + 1]), Number(offsets[i + 2])).trim();
          if (/^\d{1,9}[.)]\s+\S/.test(original))
            items.push({ line: Number(offsets[i]), original });
        }
        return items.length ? (
          <details className="agent-detail">
            <summary>Reply actions</summary>
            <button className="soft-btn" onClick={() => onSuggestions(items)}>
              Start threads from earlier items
            </button>
          </details>
        ) : null;
      };
      base.ol = ({ node, children, start, className }) => {
        const items = node?.properties["data-suggestions"]
          ? node.children.flatMap((child) => {
              if (child.type !== "element" || child.tagName !== "li" || !child.position) return [];
              const { start, end } = child.position;
              const original = text.slice(start.offset, end.offset).trim();
              return /^\d{1,9}[.)]\s+\S/.test(original) ? [{ line: start.line, original }] : [];
            })
          : [];
        return (
          <>
            <ol start={start} className={className}>
              {children}
            </ol>
            {items.length > 0 && (
              <button className="soft-btn reply-pick" onClick={() => onSuggestions(items)}>
                <ListChecks />
                Choose suggestions
              </button>
            )}
          </>
        );
      };
    }
    if (!onComment || planSource === undefined) return base;
    const source = planSource;
    // Use Markdown source offsets, including list markers and inline formatting.
    // The first paragraph of a loose list item inherits direction from its li.
    function comment(position?: {
      start: { line: number; offset?: number };
      end: { offset?: number };
    }) {
      if (position?.start.offset === undefined || position.end.offset === undefined) return null;
      const { start, end } = position;
      const label = "Comment on plan line " + start.line;
      return (
        <button
          type="button"
          className="icon plan-comment"
          aria-label={label}
          data-tooltip={label}
          onClick={() =>
            onComment?.({
              source,
              index: start.line - 1,
              quote: text.slice(start.offset, end.offset),
            })
          }
        >
          <MessageSquarePlus />
        </button>
      );
    }
    base.li = ({ node, children, ...props }) => (
      <li {...props}>
        {comment(node?.position)}
        {children}
      </li>
    );
    base.p = ({ node, children, ...props }) => (
      <p {...props}>
        {props.dir && comment(node?.position)}
        {children}
      </p>
    );
    return base;
  }, [
    host,
    prefix,
    find,
    onFile,
    onComment,
    planSource,
    text,
    onSuggestions,
    streaming,
    readOnly,
    onSidebar,
  ]);
  const content = useMemo(
    () => (
      <Markdown
        urlTransform={linkUrl}
        remarkPlugins={/[a-z]:\\/i.test(text) ? [remarkGfm, windowsDestinations] : [remarkGfm]}
        rehypePlugins={[
          ...(inlineMarkup.test(text)
            ? [
                limitedMarkup,
                rehypeRaw,
                [
                  rehypeSanitize,
                  {
                    ...defaultSchema,
                    clobberPrefix: "",
                    protocols: {
                      ...defaultSchema.protocols,
                      href: ["http", "https", "mailto", "file"],
                      src: ["http", "https", "file"],
                    },
                  },
                ] as [typeof rehypeSanitize, typeof defaultSchema],
              ]
            : []),
          [rehypeDirection, prefix],
          ...(onSuggestions && !streaming ? [replyActions] : []),
          // Bound the number of syntax spans mounted with a single reply.
          ...(streaming || text.length > 32 * 1024
            ? []
            : [
                [rehypeHighlight, { ignoreMissing: true }] as [
                  typeof rehypeHighlight,
                  { ignoreMissing: boolean },
                ],
              ]),
        ]}
        components={components}
      >
        {text}
      </Markdown>
    ),
    [components, streaming, text, prefix, onSuggestions],
  );
  // A URL or fence language can match in Markdown but disappear when rendered.
  if (match && (match.source || source === match))
    return (
      <div className="prose plain-text" ref={revealMatch(match)}>
        {text}
      </div>
    );
  return (
    <div className="prose" ref={match ? revealMatch(match, () => setSource(match)) : undefined}>
      {content}
    </div>
  );
}
