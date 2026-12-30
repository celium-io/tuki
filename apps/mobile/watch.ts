import type { ProjectFolder, ServerMessage, WorkspaceCommand, ThreadAction } from "@tuki/protocol";
import { PHONE_PROTOCOL_VERSION } from "@tuki/protocol/constants";
import {
  activity,
  activityStatus,
  activityTitle,
  isListed,
  shorten as cut,
  type ActivityStatus,
} from "@tuki/client/core/activity";
import type { Entry, Thread } from "@tuki/client/core/model";
import { projectLabels } from "@tuki/client/core/projects";
import { type Conversation, progressText } from "@tuki/client/core/state";
import { patchChat } from "@tuki/client/core/snapshots";
import type { View } from "@tuki/client/shared/view";

// The phone runs this file without its interface whenever the watch asks for
// something. It connects as one more viewer of the paired phone, does the one
// thing it was asked for and hangs up once the watch goes quiet.
export interface WatchRequest {
  id: string;
  action: "sync" | "send" | "create" | "stop" | "resume" | "respond" | "answer";
  /** The conversation on the watch. Every request carries it, so nothing is lost when the phone app restarts. */
  open?: string;
  /** Echo the conversation, provider, handoff and paused queue shown on the watch. */
  destination?: string;
  text?: string;
  root?: string;
  ask?: string;
  allow?: boolean;
  values?: Record<string, string>;
}

interface AskField {
  name: string;
  title: string;
  optional: boolean;
  options?: { value: string; title: string }[];
}

export interface WatchAsk {
  id: string;
  type: "permission" | "question";
  title: string;
  detail: string;
  /** Missing when the complete request cannot be shown or answered on a watch. */
  canAllow: boolean;
  fields: AskField[];
}

export interface WatchView {
  state: "ready" | "offline" | "update" | "revoked";
  updatedAt: number;
  running: number;
  waiting: number;
  completed: number;
  threads: { id: string; title: string; project?: string; status: ActivityStatus }[];
  projects: { root: string; title: string }[];
  detail?: {
    id: string;
    destination: string;
    title: string;
    status: ActivityStatus;
    messages: { role: "user" | "agent" | "notice"; text: string }[];
    doing?: string;
    ask?: WatchAsk;
    held: number;
    canSend: boolean;
    canStop: boolean;
  };
  reply?: string;
  result?: "ok" | "failed" | "uncertain";
  note?: string;
}

type Pairing = { url: string; device: string };
type Socket = Pick<WebSocket, "send" | "close"> & {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
};
type Permission = Extract<ServerMessage, { type: "permission" }>;
type Question = Extract<ServerMessage, { type: "question" }>;

export const listLimit = 20;
const answerLimit = 3000;
const messageLimit = 300;
const messageCount = 6;
const askLimit = 3000;
const viewLimit = 40 * 1024;
const quiet = 45000;
const patience = 15000;

// A watch shows and speaks plain text.
export function plain(text: string) {
  return text
    .replace(/^```.*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/^#{1,6} +/gm, "")
    .replace(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g, (_, bold, code) => bold ?? code)
    .replace(/^(\s*)[*-] +/gm, "$1• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface Field {
  type?: string;
  title?: string;
  description?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title?: string }[];
  anyOf?: { const: string; title?: string }[];
  minLength?: number;
  maxLength?: number;
}

function form(schema: string | null) {
  try {
    const { properties, required } = JSON.parse(schema ?? "") as {
      properties: Record<string, Field>;
      required?: string[];
    };
    const fields = Object.entries(properties).map(([name, f]) => {
      const options =
        f.type === "boolean"
          ? [
              { value: "true", title: "Yes" },
              { value: "false", title: "No" },
            ]
          : ((f.oneOf ?? f.anyOf)?.map((o) => ({ value: o.const, title: o.title ?? o.const })) ??
            f.enum?.map((value, i) => ({ value, title: f.enumNames?.[i] ?? value })));
      if (f.type !== "string" && f.type !== "boolean") throw new Error("Unsupported field");
      if (options && (!options.length || options.length > 12)) throw new Error("Too many options");
      const title = f.title ?? name;
      return {
        name,
        title: f.description ? title + "\n" + f.description : title,
        optional: !required?.includes(name),
        options,
      };
    });
    const shown = JSON.stringify(fields).length;
    return fields.length && fields.length <= 6 && shown <= askLimit
      ? { fields, properties }
      : undefined;
  } catch {
    // The phone and the computer show every other kind of form.
  }
}

// Whitespace, control characters and invisible formatting alone show no command.
const visible = (text: string) => /[^\s\p{Cc}\p{Cf}]/u.test(text);

// Agents describe a tool as JSON. Show the command as it will run and keep every other value.
function readable(detail: string): string {
  try {
    const input: unknown = JSON.parse(detail);
    if (input == null || (typeof input === "string" && !visible(input))) return "";
    if (Array.isArray(input) && !input.length) return "";
    if (typeof input !== "object" || Array.isArray(input)) return detail;
    const values = Object.entries(input);
    if (!values.length || ("command" in input && !visible(String(input.command ?? "")))) return "";
    if (values.some(([, value]) => value && typeof value === "object")) return detail;
    return values
      .map(([name, value]) => (name === "command" ? value : name + ": " + value))
      .join("\n");
  } catch {
    // The server puts compact JSON first, then output and locations on separate lines.
    // A location must never make an empty command look complete.
    const end = detail.indexOf("\n");
    if (end >= 0 && !visible(readable(detail.slice(0, end)))) return "";
    return detail;
  }
}

// The iOS relay runs in JavaScriptCore without a browser's TextEncoder.
function utf8Bytes(json: string) {
  let bytes = 0;
  for (const char of json) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function ask(request: Permission | Question): WatchAsk {
  const base = { id: request.requestId, type: request.type };
  if (request.type === "question") {
    const questions = request.url ? undefined : form(request.schema);
    return {
      ...base,
      title: cut(request.message, 500),
      detail: "",
      canAllow: !!questions && request.message.length <= 500,
      fields: questions?.fields ?? [],
    };
  }
  // Never offer Allow beside a command that is only partly on screen.
  const detail = request.presentation === "command" ? request.detail : readable(request.detail);
  const title =
    (request.owner ? "Subagent · " + request.owner + "\n" : "") +
    (request.title || "Approval required");
  const whole =
    request.hasInput === true &&
    title.length <= 300 &&
    detail.length <= askLimit &&
    visible(detail);
  // The watch cannot show the names of two different ways to allow it.
  const once = request.options.filter((option) => option.kind === "allow_once");
  return {
    ...base,
    title: cut(title, 300),
    detail: cut(detail, askLimit),
    canAllow: whole && once.length === 1,
    fields: [],
  };
}

function messages(entries: Entry[], sending: { text: string }[], failure?: string) {
  type Message = NonNullable<WatchView["detail"]>["messages"][number];
  const recent = sending.slice(-messageCount).map(({ text }): Message => ({
    role: "user",
    text: cut(plain(text), messageLimit),
  }));
  if (failure) recent.push({ role: "notice", text: cut(failure, messageLimit) });
  for (let i = entries.length - 1; i >= 0 && recent.length < messageCount; i--) {
    const entry = entries[i]!;
    if (entry.type !== "user" && entry.type !== "agent" && entry.type !== "notice") continue;
    // A notice explains why a turn ended. An old one is only history.
    if (entry.type === "notice" && recent.length) continue;
    const text = plain(entry.text);
    const latest = !recent.some((message) => message.role === "agent");
    const limit = entry.type === "agent" && latest ? answerLimit : messageLimit;
    if (text) recent.unshift({ role: entry.type, text: cut(text, limit) });
  }
  return recent;
}

class Rejected extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export function watchRelay(
  { url, device }: Pairing,
  publish: (json: string) => void,
  closed: (reason: "quiet" | "revoked") => void,
  open: (url: string) => Socket = (address) => new WebSocket(address) as Socket,
) {
  let socket: Socket | undefined;
  let connecting: Promise<void> | undefined;
  let lost: ((state: WatchView["state"]) => void) | undefined;
  let state: WatchView["state"] = "offline";
  let next = 0;
  let generation = 0;
  let lastRoundTrip = 0;
  let threads: Record<string, Thread> = {};
  let folders: ProjectFolder[] | undefined;
  let titles: Record<string, string> = {};
  let selected = "";
  let chat: Conversation | undefined;
  let showing: string | undefined;
  let updatedAt = 0;
  let previous = "";
  let working: Promise<void> = Promise.resolve();
  let hangup: ReturnType<typeof setTimeout> | undefined;
  let announcing: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >();
  const watching = new Set<() => void>();

  function drop(code: number) {
    const current = socket;
    socket = undefined;
    connecting = undefined;
    if (current) {
      current.onopen = current.onmessage = current.onclose = null;
      current.close();
    }
    clearTimeout(announcing);
    announcing = undefined;
    chat = undefined;
    state = code === 4401 ? "revoked" : code === 4406 ? "update" : "offline";
    for (const job of pending.values()) job.reject(new Error("Disconnected"));
    pending.clear();
    lost?.(state);
    for (const check of watching) check();
    if (code === 4401) {
      clearTimeout(hangup);
      threads = {};
      folders = undefined;
      titles = {};
      publish(render().json);
      closed("revoked");
    }
  }

  function connect(limit: number) {
    if (state === "revoked") return Promise.reject(new Error(state));
    return (connecting ??= new Promise<void>((resolve, reject) => {
      const ws = open(url);
      socket = ws;
      const deadline = setTimeout(() => drop(1006), limit);
      lost = (reason) => {
        clearTimeout(deadline);
        reject(new Error(reason));
      };
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            version: PHONE_PROTOCOL_VERSION,
            device,
            selected: showing ?? null,
            watching: null,
            lastSaved: null,
          }),
        );
      ws.onclose = ({ code }) => drop(code);
      ws.onmessage = ({ data }) => {
        const packet = JSON.parse(data);
        if (packet.view) {
          if (state !== "ready") {
            lastRoundTrip = Date.now();
            threads = {};
            selected = "";
            state = "ready";
            clearTimeout(deadline);
          }
          apply(packet.view);
          resolve();
          for (const check of watching) check();
          announce();
          return;
        }
        const job = pending.get(packet.id);
        if (!job) return;
        lastRoundTrip = Date.now();
        pending.delete(packet.id);
        if (typeof packet.error === "string") job.reject(new Rejected(packet.error, packet.code));
        else job.resolve(packet.value);
      };
    }));
  }

  function apply(view: View) {
    for (const [id, thread] of Object.entries(view.threads ?? {})) {
      if (thread) threads[id] = thread;
      else delete threads[id];
    }
    folders = view.projectFolders ?? folders;
    titles = view.preferences?.projectTitles ?? titles;
    chat = patchChat(view.selected === selected ? chat : undefined, view);
    selected = view.selected;
  }

  function request(command: WorkspaceCommand, limit = patience) {
    return new Promise<void>((resolve, reject) => {
      if (!socket || state !== "ready") return reject(new Error("Disconnected"));
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("No answer"));
      }, limit);
      pending.set(id, {
        resolve() {
          clearTimeout(timer);
          resolve();
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.send(JSON.stringify({ id, command }));
    });
  }

  // Incoming updates can still arrive when the phone cannot send commands.
  async function probe() {
    if (state !== "ready" || Date.now() - lastRoundTrip < 5000) return;
    await request({ type: "ping" }, 3000).catch((error) => {
      if (state === "update") throw new Rejected("Update Tuki on your computer.");
      if (socket && !(error instanceof Rejected)) drop(1006);
    });
  }

  const act = (threadId: string, action: ThreadAction) =>
    request({
      type: "thread",
      threadId,
      handoffPosition: threads[threadId]?.handoffPosition,
      action,
    });

  // The host answers a command before it sends the state that follows from it.
  function until(done: () => boolean, limit: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(finish, limit);
      function finish() {
        clearTimeout(timer);
        watching.delete(check);
        resolve();
      }
      function check() {
        if (state !== "ready" || done()) finish();
      }
      watching.add(check);
      check();
    });
  }

  function announce() {
    announcing ??= setTimeout(() => {
      announcing = undefined;
      if (state !== "ready") return;
      const { json, content } = render();
      if (content !== previous) publish(json);
      previous = content;
    }, 300);
  }

  function detail(): WatchView["detail"] {
    const thread = showing ? threads[showing] : undefined;
    if (!thread || !chat || selected !== showing) return;
    const request = chat.permissions[0];
    const waiting = !!request || !!thread.waiting;
    const running = chat.status !== "idle" && chat.status !== "ready";
    const status = waiting ? "waiting" : running ? "running" : activityStatus(thread);
    const last = chat.entries.at(-1);
    const limit = running ? undefined : thread.quotaPause;
    const doing = limit
      ? limit.scheduled
        ? "Waiting for the usage limit to reset."
        : "Choose how to continue on your phone."
      : chat.status === "working" && !waiting && last?.type === "tool"
        ? cut(last.title, 60)
        : (progressText(chat) ?? "Connecting…");
    const agent = JSON.stringify([thread.id, thread.provider, thread.handoffPosition]);
    // Native clients echo this opaque string. Only Resume depends on the queue.
    const revision = chat.paused && chat.queueRevision;
    return {
      id: thread.id,
      destination: revision ? agent + "\n" + revision : agent,
      title: activityTitle(thread),
      status,
      messages: messages(
        chat.entries,
        chat.paused ? [] : chat.queue,
        running ? undefined : thread.agentFailure?.text,
      ),
      doing: !request && (waiting || running || limit) ? doing : undefined,
      ask: request && ask(request),
      held: chat.paused ? chat.queue.length : 0,
      canSend: !request && !running,
      canStop: chat.status === "working",
    };
  }

  function render(reply?: Pick<WatchView, "reply" | "result" | "note">) {
    updatedAt = Math.max(Date.now(), updatedAt + 1);
    const { recent, ...counts } = activity(threads);
    const projectLabel = projectLabels(folders, titles, "name");
    const scratch = (root: string) => folders?.find((f) => f.root === root)?.kind === "scratch";
    const view = {
      state,
      ...counts,
      threads: recent.slice(0, listLimit).map((thread) => ({
        id: thread.id,
        title: activityTitle(thread),
        project: scratch(thread.workspace) ? undefined : cut(projectLabel(thread.workspace), 40),
        status: activityStatus(thread),
      })),
      projects: (folders ?? [])
        .filter((folder) => folder.primary && folder.kind !== "scratch")
        .slice(0, listLimit)
        .map(({ root }) => ({ root, title: cut(projectLabel(root), 40) })),
      detail: detail(),
    };
    const encode = () => JSON.stringify({ ...view, updatedAt, ...reply } satisfies WatchView);
    let json = encode();
    // Each UTF-16 unit takes at most three bytes. Most views need no second pass.
    if (json.length * 3 >= viewLimit) {
      let bytes = utf8Bytes(json);
      // Drop whole rows, keeping the open request and newest message ahead of the lists.
      for (const rows of [view.projects, view.threads, view.detail?.messages]) {
        while (rows?.length && bytes >= viewLimit) {
          const row = rows === view.detail?.messages ? rows.shift() : rows.pop();
          bytes -= utf8Bytes(JSON.stringify(row)) + (rows.length ? 1 : 0);
        }
      }
      // Even an unusually large identifier must never be clipped into a different target.
      if (bytes >= viewLimit) view.detail = undefined;
      json = encode();
    }
    return { json, content: JSON.stringify(view) };
  }

  async function create({ root, text }: WatchRequest, late: () => void) {
    const before = selected;
    await request(
      root
        ? { type: "newThread", root, provider: null, draft: "", parentId: null }
        : { type: "newScratch", provider: null, draft: "" },
    );
    await until(() => selected !== before && !!chat && !!threads[selected], patience);
    const thread = threads[selected];
    if (selected === before || !thread) throw new Error("No conversation");
    showing = selected;
    late();
    await act(selected, {
      type: "submit",
      expectedProvider: thread.provider,
      text: text!,
      suggestedDraftId: undefined,
      links: [],
      attachmentIds: [],
    });
    // The first message turns the draft into a saved conversation.
    await until(() => !threads[selected]?.transient, 2000);
  }

  // Check the request against what the computer says now, not against the watch.
  async function perform(event: WatchRequest, late: () => void) {
    const text = event.text?.trim();
    if (event.action === "create") {
      if (!text) throw new Rejected("Write a message first.");
      return create({ ...event, text }, late);
    }
    const target = showing;
    const current = detail();
    if (!target || !current)
      throw new Rejected(
        target && threads[target]
          ? "This conversation is still opening. Try again."
          : "This conversation is no longer available.",
      );
    if (event.destination?.split("\n", 1)[0] !== current.destination.split("\n", 1)[0])
      throw new Rejected("The agent changed. Review the conversation and start again.");
    switch (event.action) {
      case "send":
        if (!text) throw new Rejected("Write a message first.");
        return act(target, {
          type: "sendIndependent",
          expectedProvider: threads[target]!.provider,
          text,
        });
      case "stop":
        // Stopping an idle conversation would disconnect its agent.
        if (current.canStop) await act(target, { type: "stop" });
        return;
      case "resume":
        if (!current.held || !chat?.queueRevision || event.destination !== current.destination)
          throw new Rejected("The queue changed. Review the waiting messages on your phone.");
        return act(target, { type: "resumeQueue", revision: chat.queueRevision });
      case "respond":
      case "answer": {
        const request = chat?.permissions.find(({ requestId }) => requestId === event.ask);
        if (!request) throw new Rejected("This request was already answered.");
        return act(target, respond(request, event));
      }
    }
  }

  async function handle(event: WatchRequest, deadline: number, received: number) {
    showing = event.open;
    const reply: Pick<WatchView, "reply" | "result" | "note"> = { reply: event.id, result: "ok" };
    // The watch stops waiting. Never act on something it has given up on.
    const late = () => {
      if (received !== generation || Date.now() > deadline)
        throw new Rejected("This took too long. Try again.");
    };
    try {
      late();
      await probe();
      late();
      await connect(deadline - Date.now()).catch(() => {
        throw new Rejected("Couldn’t reach your computer. Nothing was sent.");
      });
      if (showing && showing !== selected) {
        const thread = threads[showing];
        if (thread && isListed(thread)) {
          await act(showing, { type: "selectThread" });
          await until(() => selected === showing && !!chat, patience);
        }
      }
      if (event.action !== "sync") {
        late();
        const seen = render().content;
        await perform(event, late);
        await until(() => render().content !== seen, 1000);
      }
    } catch (error) {
      reply.result = error instanceof Rejected ? "failed" : "uncertain";
      if (error instanceof Rejected)
        reply.note =
          error.code === undefined && error.message === "Invalid phone command."
            ? "Update Tuki on your computer."
            : cut(error.message, 160) || undefined;
    }
    const { json, content } = render(reply);
    previous = content;
    publish(json);
  }

  function rest() {
    clearTimeout(hangup);
    hangup = setTimeout(() => {
      drop(1000);
      closed("quiet");
    }, quiet);
  }

  return {
    receive(event: WatchRequest) {
      const deadline = Date.now() + patience;
      const received = generation;
      if (state !== "revoked") rest();
      return (working = working.then(() => handle(event, deadline, received)));
    },
    close() {
      // A phone can end background work while a probe or another request is pending.
      generation++;
      clearTimeout(hangup);
      if (socket) drop(1000);
    },
  };
}

function respond(request: Permission | Question, event: WatchRequest): ThreadAction {
  const { requestId } = request;
  if (request.type === "permission") {
    const kind = event.allow ? "allow_once" : "reject_once";
    const option = request.options.find((o) => o.kind === kind);
    if (event.allow && (!option || !ask(request).canAllow))
      throw new Rejected("Open this request on your phone.");
    return { type: "respond", requestId, optionId: option?.id ?? null };
  }
  if (!event.values) return { type: "answer", requestId, action: "decline", content: null };
  const schema = ask(request).canAllow ? form(request.schema) : undefined;
  if (!schema) throw new Rejected("Open this question on your phone.");
  const content: Record<string, string | boolean> = {};
  for (const { name, options, optional } of schema.fields) {
    const value = event.values[name]?.trim();
    const { type, minLength = 0, maxLength = Infinity } = schema.properties[name]!;
    if (!value) {
      if (!optional) throw new Rejected("Answer every question first.");
      continue;
    }
    if (options ? !options.some((o) => o.value === value) : value.length < minLength)
      throw new Rejected("Choose one of the answers.");
    if (!options && value.length > maxLength) throw new Rejected("Use a shorter answer.");
    content[name] = type === "boolean" ? value === "true" : value;
  }
  if (!Object.keys(content).length) throw new Rejected("Answer at least one question.");
  return { type: "answer", requestId, action: "accept", content: JSON.stringify(content) };
}
