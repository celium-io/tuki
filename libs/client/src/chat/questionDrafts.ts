import type { ServerMessage } from "@tuki/protocol";
import { createStore } from "zustand";
import { perHost } from "../host/host";
import type { State } from "../model/state";

type Question = Extract<ServerMessage, { type: "question" }>;

export function replyState() {
  return createStore(() => ({ pending: false, error: "" }));
}

export interface QuestionDraft {
  key: number;
  request: Question;
  session?: string;
  answers?: FormData;
  files?: Map<string, File[]>;
  reply: ReturnType<typeof replyState>;
}

// Only the first request can be edited. Leaving a chat drops its full view,
// but the thread summary still tells us when it stops waiting.
export const questionDrafts = perHost((host) => {
  const drafts = new Map<string, QuestionDraft>();
  let key = 0;
  host.lifetime.signal.addEventListener("abort", () => drafts.clear(), { once: true });
  return {
    get: (id: string) => drafts.get(id),
    reconcile(threads: State["threads"], chats: State["chats"]) {
      if (host.lifetime.signal.aborted) return;
      for (const [id, draft] of drafts) {
        const thread = threads[id];
        if (!thread?.waiting || thread.sessionId !== draft.session) drafts.delete(id);
      }
      for (const [id, chat] of Object.entries(chats)) {
        const request = chat.permissions?.[0];
        if (
          !threads[id]?.waiting ||
          request?.type !== "question" ||
          !request.schema ||
          request.url
        ) {
          drafts.delete(id);
          continue;
        }
        const previous = drafts.get(id)?.request;
        if (
          previous?.requestId === request.requestId &&
          previous.owner === request.owner &&
          previous.sessionForm === request.sessionForm &&
          previous.message === request.message &&
          previous.schema === request.schema
        )
          continue;
        drafts.set(id, {
          key: ++key,
          request,
          session: threads[id]?.sessionId,
          reply: replyState(),
        });
      }
    },
  };
});
