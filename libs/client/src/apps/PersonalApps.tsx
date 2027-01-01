import { Fragment, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FilePenLine, LayoutGrid, MessageCircle, Plus } from "lucide-react";
import type { AppCommand, AppReceipt, AppSummary } from "@tuki/protocol";
import type { Recipient } from "./AppAgent";
import { editorDrafts } from "../host/editorDrafts";
import { useHost } from "../host/host";
import { AppBuilder, useDesignDraft, useBuilderPrompt, useConversation } from "./AppBuilder";
import { NewApp, useAppSetup } from "./NewApp";
import { AppChatPanel } from "./AppChatPanel";
import type { Picked } from "./recordLabel";
import { Records } from "./Records";
import { DataSource } from "./DataSource";
import { usePage, useWrite } from "./requests";
import "./apps.css";

type ChatSelection = { picked: Picked[]; rejected?: boolean };
const useAppChats = editorDrafts<{ active: string; ids: string[] }>({ warnOnClose: false });
const useChatState = editorDrafts<{ selection: ChatSelection; recipient?: Recipient }>({
  warnOnClose: false,
});
const useAppDraft = editorDrafts<{
  text: string;
  recipient: Recipient;
  selection: ChatSelection;
  edit: symbol;
}>();

type Selection = AppReceipt & { draft: boolean; builder?: boolean };

export default function PersonalApps() {
  const host = useHost();
  const [screen, setScreen] = useState<"library" | "new" | "describe" | Selection>("library");
  const [pages, setPages] = useState<string[]>([]);
  const write = useWrite();
  const [setup, setSetup] = useAppSetup("new");
  function save(action: Extract<AppCommand, { type: "createDraft" | "publish" }>) {
    void write.run(async () => {
      const result = await host.platform.remote.request({
        type: "apps",
        action,
      });
      if (action.type === "createDraft") setSetup(undefined, setup);
      setScreen({ ...result, draft: result.published === null });
    });
  }
  if (screen === "describe" || (typeof screen === "object" && screen.builder)) {
    return (
      <div className="personal-apps">
        <div className="apps-content">
          <AppBuilder
            setup={() => setScreen("new")}
            initial={screen === "describe" ? null : screen}
            library={() => setScreen("library")}
            open={(choice) => setScreen({ ...choice, builder: false })}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="personal-apps">
      <div className="apps-content">
        {screen !== "library" && (
          <button
            className="text-action apps-back"
            disabled={write.busy}
            onClick={() => {
              write.clear();
              setScreen("library");
            }}
          >
            <ArrowLeft /> All apps
          </button>
        )}
        {write.error && <p role="alert">{write.error}</p>}
        {screen === "library" ? (
          <Library open={setScreen} pages={pages} setPages={setPages} />
        ) : screen === "new" ? (
          <NewApp describe={() => setScreen("describe")} save={save} busy={write.busy} />
        ) : (
          <Workspace
            key={screen.id + ":" + screen.revision}
            selection={screen}
            openLatest={(app) => {
              write.clear();
              setScreen({
                ...app,
                draft: app.published === null || (screen.draft && app.hasDraft),
              });
            }}
            edit={() => setScreen({ ...screen, builder: true })}
            busy={write.busy}
            publish={() => save({ type: "publish", app: screen.id, revision: screen.revision })}
          />
        )}
      </div>
    </div>
  );
}

function useResumeBuilder(id: string, onClick: () => void, context?: string, disabled = false) {
  const [local] = useDesignDraft(id);
  const [prompt] = useBuilderPrompt(id);
  const [conversation] = useConversation(id);
  const label = useId();
  if (!local && !prompt && !(id === "new" && conversation)) return null;
  return (
    <button
      className="apps-open apps-resume"
      disabled={disabled}
      onClick={onClick}
      aria-labelledby={context ? label + " " + context : undefined}
    >
      <FilePenLine />
      <span id={label}>
        <strong>{local ? "Resume design" : "Resume builder"}</strong>
        {local && (
          <>
            {" "}
            · <bdi>{local.design.name.trim() || "Untitled app"}</bdi>
          </>
        )}
        <small>
          {local
            ? prompt
              ? "Unsaved design and unsent message"
              : "Unsaved design"
            : prompt
              ? "Unsent message"
              : "Builder chat"}{" "}
          in this window
        </small>
      </span>
    </button>
  );
}

function LibraryRow({
  app,
  code,
  open,
}: {
  app: AppSummary;
  code: string;
  open: (choice: Selection) => void;
}) {
  const identity = useId();
  const review = useId();
  const resume = useResumeBuilder(
    app.id,
    () => open({ ...app, draft: app.published === null, builder: true }),
    identity,
  );
  return (
    <div className="apps-library-row">
      <button className="apps-open" onClick={() => open({ ...app, draft: app.published === null })}>
        {app.published === null ? <FilePenLine /> : <LayoutGrid />}
        <span id={identity}>
          <strong dir="auto">{app.name}</strong>
          <small>
            <span>{app.published === null ? "Unpublished draft" : "Version " + app.published}</span>
            {app.fieldLabels?.map((field, i) => (
              <Fragment key={i}>
                {" "}
                · <bdi>{field}</bdi>
              </Fragment>
            ))}{" "}
            · <bdi>#{code}</bdi>
          </small>
        </span>
      </button>
      {app.hasDraft && app.published !== null && (
        <button
          className="apps-open"
          aria-labelledby={review + " " + identity}
          onClick={() => open({ ...app, draft: true })}
        >
          <FilePenLine />
          <span id={review}>
            <strong>Review draft</strong>
            <small dir="auto">{app.draftName ?? app.name}</small>
          </span>
        </button>
      )}
      {resume}
    </div>
  );
}

function Library({
  open,
  pages,
  setPages,
}: {
  open: (choice: Selection | "new" | "describe") => void;
  pages: string[];
  setPages: (pages: string[]) => void;
}) {
  const resume = useResumeBuilder("new", () => open("describe"));
  const [setup] = useAppSetup("new");
  const { data, notice } = usePage({ type: "list", after: pages.at(-1) ?? null });
  return (
    <>
      <div className="apps-bar">
        <h2>My apps</h2>
        <button className="primary-btn" onClick={() => open("new")}>
          <Plus /> {setup ? "Resume setup" : "New app"}
        </button>
      </div>
      {notice}
      {resume && <div className="apps-library-row">{resume}</div>}
      {data?.length === 0 && !pages.length && !resume && (
        <div className="apps-empty">
          <LayoutGrid />
          <h3>Create your first app</h3>
          <p>
            Start with a blank collection or customize a template. Your apps stay in this profile.
          </p>
          <button className="soft-btn" onClick={() => open("new")}>
            {setup ? "Continue editing" : "Choose a starting point"} <ArrowRight />
          </button>
        </div>
      )}
      {data?.map((app) => {
        const short = app.id.slice(0, 8);
        const collision = data.some((other) => other.id !== app.id && other.id.startsWith(short));
        return <LibraryRow key={app.id} app={app} code={collision ? app.id : short} open={open} />;
      })}
      <div className="apps-bar">
        {!!pages.length && (
          <button className="soft-btn" onClick={() => setPages(pages.slice(0, -1))}>
            Previous apps
          </button>
        )}
        {data?.length === 50 && (
          <button className="soft-btn" onClick={() => setPages([...pages, data[49]!.id])}>
            Next apps
          </button>
        )}
        {!!pages.length && data?.length === 0 && <span>No more apps</span>}
      </div>
    </>
  );
}

function Workspace({
  openLatest,
  selection,
  edit,
  publish,
  busy,
}: {
  openLatest: (app: AppSummary) => void;
  selection: Selection;
  edit: () => void;
  publish: () => void;
  busy: boolean;
}) {
  const { id, revision, draft, published } = selection;
  const { data, notice } = usePage({ type: "open", app: id, revision, draft }, openLatest);
  const [selected, select] = useState(0);
  const [chat, showChat] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const resume = useResumeBuilder(id, edit, undefined, busy || !!notice);
  const [chats, changeChat] = useAppChats(id);
  const conversation = chats?.active || undefined;
  const chatKey = JSON.stringify([id, conversation]);
  const [state, saveState, readState] = useChatState(chatKey);
  const [draftValue, saveDraft, currentDraft] = useAppDraft(chatKey);
  const picks = draftValue?.selection ?? state?.selection ?? { picked: [] };
  const { picked } = picks;
  function rejectSelection() {
    // A refusal belongs to the submitted set, even if chat closed or typing continued.
    const refused = { picked, rejected: true };
    const saved = readState();
    if (saved?.selection === picks) saveState({ ...saved, selection: refused }, saved);
    const current = currentDraft();
    if (current?.selection === picks) saveDraft({ ...current, selection: refused }, current);
  }
  function pick(next: Picked[], reason?: "invalidate") {
    const updated = { picked: next };
    saveState({ ...state, selection: updated });
    if (draftValue)
      saveDraft({
        ...draftValue,
        selection: updated,
        edit: reason === "invalidate" ? draftValue.edit : Symbol(),
      });
  }
  const view = data?.views[selected];
  if (!data || !view) return notice;
  const live = !draft && published !== null;
  return (
    <div className="apps-workspace" data-chat={chat}>
      <div className="apps-main">
        <div className="apps-bar">
          <h2 dir="auto">{data.name}</h2>
          {resume ?? (
            <button className="soft-btn" disabled={busy || !!notice} onClick={edit}>
              <FilePenLine />
              Edit app
            </button>
          )}
          {draft && <span className="apps-label">Draft</span>}
          {live && (
            <DataSource
              key={view.id}
              target={{ app: id, published, view: view.id }}
              view={view}
              disabled={busy || !!notice}
            />
          )}
          {live && (
            <button
              ref={button}
              className="soft-btn"
              aria-label="App chat"
              aria-expanded={chat}
              onClick={() => showChat(!chat)}
            >
              <MessageCircle /> App chat{picked.length > 0 && " (" + picked.length + ")"}
            </button>
          )}
        </div>
        {draft && notice}
        {draft && (
          <div className="apps-review">
            <p>
              Review the fields and actions below. Publishing makes this version active in your
              profile. {published !== null && "Existing records stay in place."}
            </p>
            <button className="primary-btn" disabled={busy || !!notice} onClick={publish}>
              Publish app
            </button>
          </div>
        )}
        <div className="apps-bar apps-views" role="group" aria-label="Views">
          {data.views.map((v, i) => (
            <button
              className="text-action"
              key={v.id}
              aria-pressed={selected === i}
              onClick={() => select(i)}
            >
              {v.id}
            </button>
          ))}
        </div>
        {draft
          ? data.views.map((v, i) => (
              <section key={v.id} hidden={i !== selected} className="apps-schema">
                <h3>
                  {v.layout} · {v.collection}
                </h3>
                {v.fields.map((f) => (
                  <div key={f.id}>
                    <strong dir="auto">{f.label}</strong>
                    <span>
                      {f.kind.type === "money" ? f.kind.currency : f.kind.type}
                      {f.required ? " · Required" : ""}
                    </span>
                  </div>
                ))}
                <p>
                  {v.actions.length
                    ? v.actions
                        .map((a) =>
                          a.type === "toggle"
                            ? "toggle " + v.fields.find((f) => f.id === a.field)?.label
                            : a.type,
                        )
                        .join(" · ")
                    : "Read only"}
                </p>
              </section>
            ))
          : published !== null && (
              <Records
                key={view.id}
                app={id}
                published={published}
                view={view}
                openLatest={openLatest}
                unavailable={notice}
                selection={{
                  picked,
                  pick,
                  collection: data.views.find((v) => v.id === picked[0]?.view)?.collection,
                }}
              />
            )}
      </div>
      {live && chat && (
        <AppChatPanel
          key={chatKey}
          conversation={conversation}
          localChats={chats?.ids}
          switchChat={(active) =>
            changeChat({ active, ids: Array.from(new Set([...(chats?.ids ?? []), active])) })
          }
          openLatest={openLatest}
          text={draftValue?.text ?? ""}
          recipient={draftValue?.recipient ?? state?.recipient}
          draft={(text, recipient, expected) => {
            if (expected !== undefined) {
              // An automatic revision warning is still the submitted edit.
              const current = currentDraft();
              if (current?.edit === draftValue?.edit) saveDraft(undefined, current);
              // Retain the selection for follow-up questions. A stale row must be reselected.
            } else {
              if (
                state?.recipient?.agent !== recipient.agent ||
                state.recipient.model !== recipient.model
              )
                saveState({ selection: picks, recipient });
              saveDraft(text ? { text, recipient, selection: picks, edit: Symbol() } : undefined);
            }
          }}
          app={id}
          published={published}
          views={data.views}
          view={view.id}
          picked={picked}
          pick={pick}
          rejected={!!picks.rejected}
          rejectSelection={rejectSelection}
          close={() => {
            showChat(false);
            requestAnimationFrame(() => button.current?.focus());
          }}
        />
      )}
    </div>
  );
}
