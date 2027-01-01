import { createContext, useContext, type ReactNode } from "react";
import { settingsPages, settingsPaths, type SettingsPage } from "./settingsPages";

export const OpenSettings = createContext<((page: SettingsPage) => void) | undefined>(undefined);

export function SettingsLink({
  page,
  children,
  onOpen,
}: {
  page: SettingsPage;
  children: ReactNode;
  onOpen?: () => void;
}) {
  const open = useContext(OpenSettings);
  if (!open) return <>{children}</>;
  return (
    <a
      className="settings-link-inline"
      href={"#settings/" + page}
      title={"Open settings · " + settingsPages[page]}
      onClick={(event) => {
        event.preventDefault();
        onOpen?.();
        open(page);
      }}
    >
      {children}
    </a>
  );
}

export function SettingsText({ text }: { text: string }) {
  const open = useContext(OpenSettings);
  if (!open) return <>{text}</>;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const path of settingsPaths(text)) {
    parts.push(
      text.slice(end, path.index),
      <SettingsLink key={path.index} page={path.page}>
        {settingsPages[path.page]}
      </SettingsLink>,
    );
    end = path.index + path.text.length;
  }
  return (
    <>
      {parts}
      {text.slice(end)}
    </>
  );
}
