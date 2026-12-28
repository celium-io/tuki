import { useState, useMemo, useRef, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type AllowElement, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { ReplyList } from "./ReplySuggestions";
import { MessageSquarePlus, Play, ListChecks } from "lucide-react";
import type { Step, PlanSource } from "./planComments";
import { CopyButton, preview } from "./MessageActions";
import { canOpenWebLinks, WebLink } from "../WebLink";
import { revealMatch, type SearchHit } from "./revealMatch";
import { useHost, type Host } from "../host/host";

function CodeBlock({ children, language }: { children: ReactNode; language: string }) {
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
      <pre ref={block} tabIndex={0}>
        {children}
      </pre>
    </section>
  );
}

function linkUrl(url: string) {
  // Make drive letters and single-file line references paths, never URL schemes.
  if (/^[a-z]:[\\/]/i.test(url)) return "/" + url;
  if (/^[^:/]+:\d+(?::\d+)?$/.test(url)) return "./" + url;
  return defaultUrlTransform(url);
}

type MarkdownParent = NonNullable<Parameters<AllowElement>[2]>;

// Set direction on the generated elements so IDs, classes and accessibility attributes survive.
// A quote or loose list item needs its first paragraph to inherit its direction. Otherwise
// dir=auto skips that paragraph when choosing which side to place the border or marker on.
function rehypeDirection() {
  return function visit(parent: MarkdownParent) {
    let inherit =
      parent.type === "element" && (parent.tagName === "li" || parent.tagName === "blockquote");
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      const tag = child.tagName;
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
  onFile?: (path: string) => void,
  onSidebar?: () => void,
): Components {
  function link(url: string | undefined, children: ReactNode) {
    if (!url) return children;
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
          {children !== url && <code dir="ltr"> ({url})</code>}
        </span>
      );
    const follow = (event: React.MouseEvent) => {
      event.preventDefault();
      try {
        onFile(decodeURIComponent(url).replace(/^\/([A-Za-z]:[\\/])/, "$1"));
      } catch {
        host.report("This file link has an invalid path.");
      }
    };
    return (
      <a dir="auto" href={url} onClick={follow}>
        {children}
      </a>
    );
  }
  return {
    a: ({ href, children }) => link(href, children),
    // External images load only through an explicit user action.
    img: ({ alt, src }) => link(typeof src === "string" ? src : undefined, alt || "Image"),
    table: ({ children }) => (
      <div className="table-scroll">
        <table>{children}</table>
      </div>
    ),
    pre({ node, children }) {
      const code = node?.children[0];
      const classes = code?.type === "element" ? String(code.properties.className) : "";
      return (
        <CodeBlock language={classes.match(/language-([\w+#-]+)/)?.[1] ?? ""}>{children}</CodeBlock>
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
  const [source, setSource] = useState<{ text: string; query: string }>();
  const components = useMemo(() => {
    const base = renderers(host, onFile, onSidebar);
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
  }, [host, onFile, onComment, planSource, text, onSuggestions, streaming, readOnly, onSidebar]);
  const content = useMemo(
    () => (
      <Markdown
        urlTransform={linkUrl}
        remarkPlugins={[remarkGfm]}
        rehypePlugins={
          // Bound the number of syntax spans mounted with a single reply.
          streaming || text.length > 32 * 1024
            ? [rehypeDirection, ...(onSuggestions && !streaming ? [replyActions] : [])]
            : [
                rehypeDirection,
                ...(onSuggestions ? [replyActions] : []),
                [rehypeHighlight, { ignoreMissing: true }],
              ]
        }
        components={components}
      >
        {text}
      </Markdown>
    ),
    [components, streaming, text, onSuggestions],
  );
  // A URL or fence language can match in Markdown but disappear when rendered.
  if (match && source?.text === text && source.query === match.text)
    return (
      <div className="prose plain-text" ref={revealMatch(match)}>
        {text}
      </div>
    );
  return (
    <div
      className="prose"
      ref={match ? revealMatch(match, () => setSource({ text, query: match.text })) : undefined}
    >
      {content}
    </div>
  );
}
