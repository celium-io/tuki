import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import type { SidebarChange, SidebarLayout } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats } from "../chat/store";
import type { Thread } from "../model/model";
import * as Dialog from "../Dialog";
import { Modal } from "./Modal";
import "./arrange.css";

type Item = { id: string; title: string };
type Move = (
  change: SidebarChange,
  announcement: string,
  revision?: string,
  done?: () => void,
) => void;

function OrderList({
  title,
  items,
  move,
  busy,
  type,
}: {
  title: string;
  items: Item[];
  move: Move;
  busy: boolean;
  type: "orderPins" | "orderProjects" | "orderGroups";
}) {
  const list = useRef<HTMLUListElement>(null);
  const [target, setTarget] = useState<number>();
  const drag = useRef<{ ids: string[]; from: number; pointer: number; move: Move } | null>(null);
  const ids = items.map((item) => item.id);
  function reorder(from: number, to: number, save: Move, order: string[]) {
    if (busy || from === to || to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    save({ type, ids: next }, "Moved to position " + (to + 1) + " of " + next.length);
  }
  function cancel() {
    drag.current = null;
    setTarget(undefined);
  }
  return (
    <section>
      <h3>{title}</h3>
      <ul ref={list} aria-label={title}>
        {items.map(({ id, title: name }, i) => (
          <li key={id} data-target={target === i || undefined}>
            <button
              className="grip"
              aria-label={"Move " + name}
              aria-disabled={busy}
              onPointerDown={(event) => {
                if (busy || !event.isPrimary || event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { ids, from: i, pointer: event.pointerId, move };
              }}
              onPointerMove={(event) => {
                if (drag.current?.pointer !== event.pointerId || !list.current) return;
                const box = list.current.getBoundingClientRect();
                if (
                  event.clientX < box.left ||
                  event.clientX > box.right ||
                  event.clientY < box.top ||
                  event.clientY > box.bottom
                ) {
                  setTarget(undefined);
                  return;
                }
                const row = [...list.current.children].findIndex(
                  (el) => event.clientY < el.getBoundingClientRect().bottom,
                );
                setTarget(row < 0 ? undefined : row);
              }}
              onLostPointerCapture={cancel}
              onPointerCancel={cancel}
              onPointerUp={(event) => {
                const start = drag.current;
                if (start?.pointer === event.pointerId && target !== undefined)
                  reorder(start.from, target, start.move, start.ids);
                cancel();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") cancel();
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                reorder(i, i + (event.key === "ArrowUp" ? -1 : 1), move, ids);
              }}
            >
              <GripVertical />
            </button>
            <span>{name}</span>
            <button
              aria-label={"Move up: " + name}
              aria-disabled={busy || i === 0}
              onClick={() => reorder(i, i - 1, move, ids)}
            >
              <ArrowUp />
            </button>
            <button
              aria-label={"Move down: " + name}
              aria-disabled={busy || i === items.length - 1}
              onClick={() => reorder(i, i + 1, move, ids)}
            >
              <ArrowDown />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GroupEditor({
  layout,
  named,
  move,
  busy,
}: {
  layout: SidebarLayout;
  named: Item[];
  move: Move;
  busy: boolean;
}) {
  const [editing, setEditing] = useState("");
  const [revision, setRevision] = useState("");
  const [name, setName] = useState("");
  const group = layout.groups.find((g) => g.id === editing);
  return (
    <section className="group-editor">
      <h3>Project groups</h3>
      {editing && !group && <p role="alert">This group was dissolved. Cancel to choose another.</p>}
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || busy || (editing && !group)) return;
          move(
            editing ? { type: "renameGroup", id: editing, name } : { type: "createGroup", name },
            editing ? "Group renamed" : "Group created",
            editing ? revision : layout.revision,
            () => {
              setEditing("");
              setName("");
            },
          );
        }}
      >
        <input
          disabled={busy}
          aria-label="Group name"
          placeholder="Group name"
          maxLength={64}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button className="soft-btn" disabled={busy || !name.trim() || (!!editing && !group)}>
          {editing ? "Rename" : "Create group"}
        </button>
        {editing && (
          <button
            type="button"
            className="soft-btn"
            onClick={() => {
              setEditing("");
              setName("");
            }}
          >
            Cancel
          </button>
        )}
      </form>
      {layout.groups.map((g) => (
        <div className="row" key={g.id}>
          <span>{g.name}</span>
          <button
            className="soft-btn"
            disabled={busy}
            aria-label={"Rename " + g.name}
            onClick={() => {
              setEditing(g.id);
              setRevision(layout.revision);
              setName(g.name);
            }}
          >
            Rename
          </button>
          <button
            className="soft-btn"
            disabled={busy}
            aria-label={"Dissolve " + g.name}
            onClick={() =>
              move({ type: "dissolveGroup", id: g.id }, "Group dissolved. Projects kept.")
            }
          >
            Dissolve
          </button>
        </div>
      ))}
      {!!layout.groups.length &&
        named.map((p) => (
          <label className="row" key={p.id}>
            <span>{p.title}</span>
            <select
              aria-label={"Group for " + p.title}
              disabled={busy}
              value={layout.groups.find((g) => g.projects.includes(p.id))?.id ?? ""}
              onChange={(event) =>
                move(
                  { type: "groupProject", projectId: p.id, groupId: event.target.value || null },
                  "Project moved",
                )
              }
            >
              <option value="">Ungrouped</option>
              {layout.groups.map((g) => (
                <option value={g.id} key={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        ))}
    </section>
  );
}

export function ArrangeSidebar({
  layout,
  projects,
  threads,
  close,
}: {
  layout: SidebarLayout;
  projects: { id: string; title: string; items: Thread[] }[];
  threads: Record<string, Thread>;
  close: () => void;
}) {
  const host = useHost();
  const offline = useChats((s) => s.disconnected);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const busy = pending || !!offline;
  const move: Move = async (change, announcement, revision = layout.revision, done) => {
    if (busy) return;
    setPending(true);
    setError("");
    setStatus("");
    try {
      await host.platform.remote.request({
        type: "changeSidebar",
        revision,
        change,
      });
      done?.();
      setStatus(announcement);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save sidebar order.");
    } finally {
      setPending(false);
    }
  };
  const named = projects.filter((p) => p.id);
  const groups = layout.groups ?? [];
  const memberships = new Map(groups.flatMap((g) => g.projects.map((id) => [id, g.id] as const)));
  return (
    <Modal className="arrange-sidebar" onDismiss={close}>
      <div className="row">
        <Dialog.Title>Arrange sidebar</Dialog.Title>
        <button className="soft-btn" onClick={close}>
          Done
        </button>
      </div>
      <Dialog.Description>
        Drag a handle or focus it and press Up or Down. Changes apply to this host.
      </Dialog.Description>
      <div className="arrange-lists">
        {host.platform.capabilities.manageHost && layout.groups && (
          <GroupEditor named={named} layout={layout} move={move} busy={busy} />
        )}
        {host.platform.capabilities.manageHost && groups.length > 1 && (
          <OrderList
            title="Group order"
            type="orderGroups"
            items={layout.groups.map((g) => ({ id: g.id, title: g.name }))}
            move={move}
            busy={busy}
          />
        )}
        {[undefined, ...groups].map((group) => {
          const items = named.filter((p) => memberships.get(p.id) === group?.id);
          if (items.length < 2) return null;
          return (
            <OrderList
              key={group?.id ?? "projects"}
              title={group?.name ?? (groups.length ? "Ungrouped projects" : "Projects")}
              type="orderProjects"
              items={items}
              busy={busy}
              move={(change, announcement) => {
                if (change.type !== "orderProjects") return;
                let i = 0;
                const ids = named.map((p) =>
                  memberships.get(p.id) === group?.id ? change.ids[i++]! : p.id,
                );
                move({ type: "orderProjects", ids }, announcement);
              }}
            />
          );
        })}
        {projects.map((project) => {
          const pins = new Map<string, Thread[]>();
          for (const t of project.items) {
            if (!t.pinned || t.sideChat || t.archived || t.transient) continue;
            const key = t.parentId ?? "";
            const siblings = pins.get(key) ?? [];
            siblings.push(t);
            pins.set(key, siblings);
          }
          return [...pins].map(
            ([parent, items]) =>
              items.length > 1 && (
                <OrderList
                  key={parent}
                  title={"Pinned in " + (threads[parent]?.title ?? project.title)}
                  type="orderPins"
                  items={items}
                  move={move}
                  busy={busy}
                />
              ),
          );
        })}
        {!projects.some((p) => p.items.filter((t) => t.pinned && !t.archived).length > 1) && (
          <p>Pin two threads in the same list to arrange them.</p>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div role="status">{offline ? "Offline" : status}</div>
    </Modal>
  );
}
