import * as Menu from "@radix-ui/react-context-menu";
import { find } from "linkifyjs";
import { useState, type ReactElement, type ReactNode } from "react";
import { webLink } from "./platform/webLink";
import { browser } from "./browser/client";
import { localHost, useHost, type Host } from "./host/host";

// Links open on this device, whichever host the text came from.
export function canOpenWebLinks() {
  return localHost.platform.capabilities.openLinks || !!localHost.platform.openExternal;
}

export function openWebLink(
  host: Host,
  value: string,
  external = localHost.preferences.getState().openLinksExternally,
  onSidebar?: () => void,
) {
  const { report } = host;
  const url = webLink(value);
  if (!url || !canOpenWebLinks()) return;
  if (!external && !host.id && localHost.platform.capabilities.openLinks) {
    onSidebar?.();
    return void browser.open(url).catch(report);
  }
  if (!localHost.platform?.openExternal) return report("The external browser is unavailable.");
  void localHost.platform.openExternal(url).catch(report);
}

// Terminal links are painted cells. Keep the target when the pointer moves into the menu.
export function LinkMenu({
  url,
  actions,
  children,
  onSidebar,
}: {
  url?: string;
  actions?: () => ReactNode;
  children: ReactElement;
  onSidebar?: () => void;
}) {
  const host = useHost();
  const [target, setTarget] = useState<string>();
  const [items, setItems] = useState<ReactNode>();
  return (
    <Menu.Root
      onOpenChange={(open) => {
        setTarget(open ? url : undefined);
        setItems(open ? actions?.() : undefined);
      }}
    >
      {/* Disable only the menu, without marking the terminal itself as disabled. */}
      <Menu.Trigger asChild disabled={!url && !actions} data-disabled={undefined}>
        {children}
      </Menu.Trigger>
      {(target || items) && (
        <Menu.Portal>
          <Menu.Content className="popup" aria-label={target ? "Open link" : "Terminal actions"}>
            {items}
            {items && target && <Menu.Separator />}
            {target && (
              <>
                {!host.id && localHost.platform.capabilities.openLinks && (
                  <Menu.Item onSelect={() => openWebLink(host, target, false, onSidebar)}>
                    Open in sidebar browser
                  </Menu.Item>
                )}
                <Menu.Item
                  disabled={!localHost.platform?.openExternal}
                  onSelect={() => openWebLink(host, target, true)}
                >
                  Open in external browser
                </Menu.Item>
                <Menu.Separator />
                <Menu.Item
                  onSelect={() => void navigator.clipboard.writeText(target).catch(host.report)}
                >
                  Copy link
                </Menu.Item>
              </>
            )}
          </Menu.Content>
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}

export function WebLink({
  href,
  children,
  onSidebar,
}: {
  href: string;
  children: ReactNode;
  onSidebar?: () => void;
}) {
  const host = useHost();
  const url = webLink(href);
  if (!url || !canOpenWebLinks()) return children;
  return (
    <LinkMenu url={url} onSidebar={onSidebar}>
      <a
        dir="auto"
        href={url}
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault();
          openWebLink(host, url, undefined, onSidebar);
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            openWebLink(host, url, undefined, onSidebar);
          }
        }}
      >
        {children}
      </a>
    </LinkMenu>
  );
}

// Keep a leading slash or dollar sign with a command inside right-to-left prose.
function plainText(text: string) {
  if (!/[$/]/.test(text)) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(/(?:^|\s)([$/][\w./:-]+)/g)) {
    const end = match.index + match[0].length;
    const token = match[1]!;
    parts.push(
      text.slice(start, end - token.length),
      <bdi key={end} dir="ltr">
        {token}
      </bdi>,
    );
    start = end;
  }
  if (!start) return text;
  parts.push(text.slice(start));
  return parts;
}

export function linkedText(text: string) {
  if (!/https?:\/\//i.test(text)) return plainText(text);
  const parts: ReactNode[] = [];
  let start = 0;
  for (const link of find(text, "url")) {
    if (!webLink(link.value)) continue;
    parts.push(
      plainText(text.slice(start, link.start)),
      canOpenWebLinks() ? (
        <WebLink key={link.start} href={link.value}>
          {link.value}
        </WebLink>
      ) : (
        <bdi key={link.start} dir="ltr">
          {link.value}
        </bdi>
      ),
    );
    start = link.end;
  }
  parts.push(plainText(text.slice(start)));
  return parts;
}
