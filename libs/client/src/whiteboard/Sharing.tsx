import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { BoardAccess, BoardAction } from "@tuki/protocol";
import { useChats } from "../chat/state";
import { useHost } from "../host/host";
import type { Elements } from "./sketches";
import type { useSharedBoard } from "./shared";

export function Sharing({
  board,
  local,
  done,
}: {
  board: ReturnType<typeof useSharedBoard>;
  local: Elements;
  done: () => void;
}) {
  const { view, run, busy, dirty, problem } = board;
  const links = useChats((s) => s.hosts?.linked);
  const [target, setTarget] = useState("");
  const owner = !!useHost().platform.manageHosts;
  const options = Array.from(links ?? []).flatMap(([host, link]) => {
    if (!link.control || link.status !== "connected") return [];
    const revision = link.control;
    return Array.from(link.threads)
      .filter(([, t]) => !t.archived)
      .map(([thread, t]) => ({
        host,
        thread,
        revision,
        title: link.name + " / " + (t.title || thread),
      }));
  });
  const selected = options.find((o) => key(o) === target);
  function key(o: (typeof options)[number]) {
    return JSON.stringify([o.host, o.revision, o.thread]);
  }
  function access(
    label: string,
    value: BoardAccess,
    change: (access: BoardAccess) => BoardAction,
    editable = true,
  ) {
    return (
      <select
        aria-label={label}
        value={value}
        onChange={(e) => void run(change(e.target.value as BoardAccess))}
      >
        <option value="off">Off</option>
        <option value="view">Can view</option>
        <option value="edit" disabled={!editable}>
          Can edit
        </option>
      </select>
    );
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) done();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog board-sharing" aria-describedby={undefined}>
          <div className="row">
            <Dialog.Title>Shared whiteboard</Dialog.Title>
            <div className="spacer" />
            <button type="button" className="soft-btn" disabled={busy} onClick={done}>
              Done
            </button>
          </div>
          <fieldset disabled={busy || dirty}>
            {view?.state === "private" &&
              (owner ? (
                <>
                  <p>
                    Save an editable copy on this server. Your private sketch stays separate. Agents
                    and other servers start with no access.
                  </p>
                  <button
                    className="primary-btn"
                    type="button"
                    onClick={() =>
                      void run({ type: "publish", elements: structuredClone([...local]) })
                    }
                  >
                    Create shared board
                  </button>
                  {options.length > 0 && (
                    <>
                      <label>
                        Request a board from another server
                        <select value={target} onChange={(e) => setTarget(e.target.value)}>
                          <option value="">Choose a linked thread</option>
                          {options.map((o) => (
                            <option key={key(o)} value={key(o)}>
                              {o.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p>The owner sees this server and thread name. Your sketch stays here.</p>
                      <button
                        className="soft-btn"
                        type="button"
                        disabled={!selected}
                        onClick={() =>
                          selected &&
                          void run({
                            type: "join",
                            host: selected.host,
                            thread: selected.thread,
                            revision: selected.revision,
                          })
                        }
                      >
                        Request access
                      </button>
                    </>
                  )}
                </>
              ) : (
                <p>Create or join a board from the desktop app.</p>
              ))}
            {view?.state === "owner" && owner && (
              <>
                <p>
                  On another computer, open the destination thread and request this board through a
                  control link. Only approve requests you recognize.
                </p>
                {view.requests.map((r) => (
                  <div key={r.id} className="board-access">
                    <div>
                      <strong dir="auto">{r.title || "Untitled"}</strong>
                      <p>
                        {r.host} · {r.thread}
                      </p>
                    </div>
                    {access("Access for " + r.title, r.access, (a) => ({
                      type: "grant",
                      revision: view.revision,
                      id: r.id,
                      access: a,
                    }))}
                    {r.access === "off" && (
                      <button
                        type="button"
                        className="soft-btn"
                        onClick={() =>
                          void run({
                            type: "grant",
                            revision: view.revision,
                            id: r.id,
                            access: "off",
                          })
                        }
                      >
                        Deny
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
            {view?.state === "unavailable" && (
              <>
                <p>
                  Owner offline or access revoked. Reconnect to check again, or leave this board.
                </p>
                {owner && view.agent !== "off" && (
                  <button
                    type="button"
                    className="soft-btn"
                    onClick={() =>
                      void run({ type: "agent", access: "off", revision: view.revision })
                    }
                  >
                    Turn off agent access
                  </button>
                )}
              </>
            )}
            {view?.state === "pending" && (
              <p>Waiting for the board owner to approve this thread.</p>
            )}
            {view && board.shared && !owner && (
              <p>
                {view.access === "edit" ? "You can edit this board." : "You can view this board."}{" "}
                Manage access on the desktop app.
              </p>
            )}
            {view && board.shared && owner && (
              <label>
                Agent in this thread
                {access(
                  "Agent in this thread",
                  view.agent,
                  (a) => ({ type: "agent", revision: view.revision, access: a }),
                  view.access === "edit",
                )}
              </label>
            )}
            {owner &&
              view &&
              (view.state === "pending" ||
                view.state === "shared" ||
                view.state === "unavailable") && (
                <button
                  type="button"
                  className="soft-btn"
                  onClick={() => void run({ type: "leave", revision: view.revision })}
                >
                  Leave board
                </button>
              )}
          </fieldset>
          {busy && <p role="status">Updating…</p>}
          {problem && <p role="alert">{problem}</p>}
          {problem && (
            <button type="button" className="soft-btn" onClick={() => void run({ type: "read" })}>
              Try again
            </button>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
