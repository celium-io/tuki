import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FilePenLine, LayoutGrid, MessageCircle, Plus } from "lucide-react";
import type { AppCommand, AppReceipt, AppSummary } from "@tuki/protocol";
import { editorDrafts } from "../host/editorDrafts";
import { useHost } from "../host/host";
import { AppBuilder } from "./AppBuilder";
import { NewApp, useAppSetup } from "./NewApp";
import { AppChatPanel } from "./AppChatPanel";
import type { Picked } from "./recordLabel";
import { Records } from "./Records";
import { usePage, useWrite } from "./requests";
import "./apps.css";

const useAppDraft = editorDrafts<{ text: string; picked: Picked[]; edit: symbol }>();

type Selection = AppReceipt & { draft: boolean; builder?: boolean };

export default function PersonalApps() {
  const host = useHost();
  const [screen, setScreen] = useState<"library" | "new" | "describe" | Selection>("library");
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
          <Library open={setScreen} />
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

function Library({ open }: { open: (choice: Selection | "new") => void }) {
  const [setup] = useAppSetup("new");
  const [pages, setPages] = useState<string[]>([]);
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
      {data?.length === 0 && !pages.length && (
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
      {data?.map((app) => (
        <div className="apps-library-row" key={app.id}>
          <button
            className="apps-open"
            onClick={() => open({ ...app, draft: app.published === null })}
          >
            {app.published === null ? <FilePenLine /> : <LayoutGrid />}
            <span>
              <strong dir="auto">{app.name}</strong>
              <small>
                {app.published === null ? "Unpublished draft" : "Version " + app.published}
              </small>
            </span>
          </button>
          {app.hasDraft && app.published !== null && (
            <button className="soft-btn" onClick={() => open({ ...app, draft: true })}>
              Review draft
            </button>
          )}
        </div>
      ))}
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
  const [draftValue, saveDraft, currentDraft] = useAppDraft(id);
  const [rows, setRows] = useState<Picked[]>(() => draftValue?.picked ?? []);
  const picked = draftValue?.picked ?? rows;
  function pick(next: Picked[], reason?: "invalidate") {
    setRows(next);
    if (draftValue)
      saveDraft({
        ...draftValue,
        picked: next,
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
          <button className="soft-btn" disabled={busy || !!notice} onClick={edit}>
            <FilePenLine />
            Edit app
          </button>
          {draft && <span className="apps-label">Draft</span>}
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
          openLatest={openLatest}
          text={draftValue?.text ?? ""}
          draft={(text, expected) => {
            if (expected !== undefined) {
              // An automatic revision warning is still the submitted edit.
              const current = currentDraft();
              if (current?.edit === draftValue?.edit) saveDraft(undefined, current);
              // Retain the selection for follow-up questions. A stale row must be reselected.
            } else saveDraft(text ? { text, picked, edit: Symbol() } : undefined);
          }}
          app={id}
          published={published}
          views={data.views}
          view={view.id}
          picked={picked}
          pick={pick}
          close={() => {
            showChat(false);
            requestAnimationFrame(() => button.current?.focus());
          }}
        />
      )}
    </div>
  );
}
