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
import { MessageSquarePlus, Play, ListChecks } from "lucide-react";
import type { Step, PlanSource } from "./planComments";
import { CopyButton, preview } from "./MessageActions";
import { canOpenWebLinks, WebLink } from "../WebLink";
import { openDisclosures, revealMatch, type SearchHit } from "./revealMatch";
import { formatCallout, inlineMarkup, windowsDestinations } from "./replyMarkup";
import { useHost, type Host } from "../host/host";

function Diagram({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    if (!open || source.length > 16384) return;
    let worker: Worker;
    let timeout: number;
    function finish(svg?: string) {
      worker?.terminate();
      window.clearTimeout(timeout);
      setUrl(svg ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) : null);
    }
    try {
      worker = new Worker(new URL("./diagram.worker.ts", import.meta.url), { type: "module" });
      timeout = window.setTimeout(() => finish(), 5000);
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = () => finish();
      worker.postMessage(source);
    } catch {
      finish();
    }
    return () => {
      worker?.terminate();
      window.clearTimeout(timeout);
    };
  }, [open, source]);
  return (
    <div className="diagram" data-search-boundary>
      <button
        className="soft-btn"
        aria-expanded={open}
        onClick={() => {
          setUrl(undefined);
          setOpen(!open);
        }}
      >
        {open ? "Close preview" : "Preview diagram"}
      </button>
      {open &&
        (url ? (
          <img alt="Mermaid diagram" src={url} />
        ) : (
          <span role="status">
            {url === null || source.length > 16384
              ? "Couldn’t preview this diagram. The source is below."
              : "Preparing diagram…"}
          </span>
        ))}
    </div>
  );
}

function CodeBlock({
  children,
  language,
  diagram,
}: {
  children: ReactNode;
  language: string;
  diagram?: string;
}) {
  const host = useHost();
  const block = useRef<HTMLPreElement>(null);
  const code = () => block.current?.textContent ?? "";
  return (
    <section className="code-block" dir="ltr">
      <div className="code-header">
        <span>{language || "text"}</span>
        {host.platform.capabilities.previewHtml && /^html?$/i.test(language) && (
          <button className="text-action" onClick={() => preview(host, code(), "HTML preview")}>
            <Play />
            Run HTML
          </button>
        )}
        <CopyButton getText={code} />
      </div>
      {diagram && <Diagram key={diagram} source={diagram} />}
      <pre ref={block} tabIndex={0}>
        {children}
      </pre>
    </section>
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
        if (node.type !== "text" || !node.value.includes("file:///")) continue;
        const parts: typeof parent.children = [];
        let end = 0;
        for (const hit of node.value.matchAll(/\bfile:\/\/\/(?!\/)[^\s<>"')\]]+/g)) {
          const href = hit[0].replace(/[.,;:]+$/, "");
          parts.push(
            { type: "text", value: node.value.slice(end, hit.index) },
            {
              type: "element",
              tagName: "a",
              properties: { href },
              children: [{ type: "text", value: href }],
            },
          );
          end = hit.index + href.length;
        }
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
  onFile?: (path: string) => void,
  onSidebar?: () => void,
): Components {
  function link(url: string | undefined, children: ReactNode, description?: string) {
    if (!url) return children;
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
    const follow = (event: React.MouseEvent) => {
      event.preventDefault();
      try {
        const path = decodeURIComponent(url.replace(/^file:\/\//i, ""));
        if (/^[\\/]{2}/.test(path) || /\p{Cc}/u.test(path)) throw Error();
        onFile(path.replace(/^\/([A-Za-z]:[\\/])/, "$1"));
      } catch {
        host.report("This file link has an invalid path.");
      }
    };
    return (
      <a dir="auto" href="#" onClick={follow}>
        {children}
      </a>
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
      return (
        <CodeBlock
          language={language}
          diagram={language.toLowerCase() === "mermaid" && code ? toString(code) : undefined}
        >
          {children}
        </CodeBlock>
      );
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
  const components = useMemo(() => {
    const base = renderers(host, prefix, onFile, onSidebar);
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
