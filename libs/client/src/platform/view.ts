import type { ChatPatch, PhoneFailure, WorkspaceUpdate } from "@tuki/protocol";
import type { Thread, Entry } from "../model/model";
import type { Conversation } from "../model/state";
import type { Preferences } from "./preferences";
import type { InstalledAgent } from "./session";
import type { DetectedAgent } from "./agentRegistry";

export interface ChatView extends ChatPatch<Entry> {
  chat?: Omit<
    Conversation,
    "activity" | "entries" | "commandGroups" | "queue" | "queueRevision" | "images" | "stash"
  >;
  outbox?: Pick<Conversation, "queue" | "queueRevision" | "images" | "stash">;
}
export type View = WorkspaceUpdate<Entry>["view"] &
  ChatView & {
    side?: ChatView;
    otherSide?: ChatView;
    threads?: Record<string, Thread | null>;
    preferences?: Preferences;
    agents?: InstalledAgent[];
    modelPreviews?: {
      workspace: string;
      providers: Record<
        string,
        { revision: string | null; options: import("@tuki/protocol").ConfigOption[] }
      >;
    };
    error?: string;
  };
export type Endpoint = { url: string; token: string; browserOrigin?: string };
export interface InstallProgress {
  stage: "Preparing" | "Downloading" | "Installing" | "Finishing";
  percent?: number;
}

export type MarkdownSave = "saved" | "canceled" | "failed";

export type HostWarning =
  | { kind: "phone"; reason: PhoneFailure; message: string }
  | { kind: "web"; message: string; retrying?: boolean };

export interface Native {
  windows?: import("./platform").Platform["windows"];
  threadWindow?: () => Promise<string>;
  bookmarks?: import("./bookmarks").BookmarkHost;
  zoom?: import("./platform").Platform["zoom"];
  runningWork?(running: boolean): void;
  updates?: import("./platform").Platform["updates"];
  notifications?: import("./platform").Platform["notifications"];
  backups?: import("./platform").Platform["backups"];
  dictation?: import("./platform").Platform["dictation"];
  onHostWarning?(handler: (warning?: HostWarning) => void): () => void;
  endpoint(): Promise<Endpoint>;
  openExternal(url: string): Promise<void>;
  chooseFolder(): Promise<string | undefined>;
  exportThread(content: string): Promise<MarkdownSave>;
  copyImage?: import("./platform").Platform["copyImage"];
  saveFile?: import("./platform").Platform["saveFile"];
  localFiles?: import("./platform").Platform["localFiles"];
  saveAttachment?: import("./platform").Platform["saveAttachment"];
  visual(html: string): Promise<string>;
  releaseVisual(url: string): Promise<void>;
  catalog(): Promise<import("./session").RegistryEntry[]>;
  detect(): Promise<DetectedAgent[]>;
  install(
    selection:
      | ({ source: "detected" } & DetectedAgent)
      | {
          source: "registry";
          id: string;
          version: string;
          provider: string;
          installId?: string | null;
          automatic: boolean;
        },
    report?: (progress: InstallProgress) => void,
  ): Promise<{ id: string; agent: { version: string; installId?: string } } | null>;
  automatic(installId: string, enabled?: boolean): Promise<boolean | null>;
  browser: Pick<
    import("./platform").Platform["browser"],
    "layout" | "nativeKey" | "onShortcut" | "setBindings" | "onWorkspaceShortcut"
  >;
}
