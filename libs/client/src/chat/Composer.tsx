import { sideInputId } from "../app/focusPrompt";
import { useDraftCheckout } from "./DraftCheckout";
import { setInstalled, useAgents, useProviderName } from "../agents/agents";
import { detectedAction, type DetectedAgent, localAgent } from "../platform/agentRegistry";
import { ModelEffort, ModelPicker, modelSummary, type PickerVisibility } from "./ModelPicker";
import { flushSync } from "react-dom";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { useStore } from "zustand";
import { dictationReviews, sameDraft } from "./dictationReview";
import {
  ArrowUpLeft,
  Ellipsis,
  FilePlus2,
  Forward,
  ImagePlus,
  PencilRuler,
  MonitorPlay,
  Paperclip,
  FolderOpen,
  ShieldCheck,
  Square,
  X,
  Archive,
  Link2,
  TriangleAlert,
} from "lucide-react";
import { DictationButton } from "./DictationButton";
import { useDictation } from "./dictation";
import { FilePicker } from "../FilePicker";
import { insertText } from "./insertText";
import { PinnedPhrases } from "./PinnedPhrases";
import { PromptGrass } from "../parrot/ParrotScene";
import * as Dialog from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ariaKeys, keyLabel } from "../platform/keys";
import { modelName } from "./modelChoices";
import { preparing } from "../model/state";
import { PromptInput, SendButton, useSendKeys } from "./PromptInput";
import { type Thread, type UserPrompt, commandText } from "./history";
import { useChats, busy, type Conversation, useChatActions } from "./store";
import { RecoveredDrafts } from "../host/UnsavedEdits";
import {
  PromptQueue,
  useQueueDelivery,
  ShareAttachments,
  shareKey,
  shareTargets,
} from "./PromptQueue";
import { preserveNewFocus } from "../app/focusPrompt";
import { PromptAttachments, useAttachments } from "./PromptAttachments";
import { Question } from "./Question";
import { questionDrafts } from "./questionDrafts";
import { Approval } from "./Approval";
import { AgentAccount } from "./AgentAccount";
import { AgentFailure } from "./AgentFailure";
import { isFullAccess } from "./SessionOption";
import { preview } from "./MessageActions";
import { usePromptSuggestions } from "./usePromptSuggestions";
import { usePromptEditor } from "./usePromptEditor";
import { usePromptHistory } from "./usePromptHistory";
import { PastePreview, pasteThreshold } from "./PastePreview";
import { PastedText } from "./upload";
import { PromptTools, type PromptPanel } from "./PromptTools";
import { pastedPromptHash, promptPrefix } from "./promptLink";
import { useHost } from "../host/host";
import { Whiteboard } from "../whiteboard/Whiteboard";
import { hasSketch } from "../whiteboard/sketches";

const sideCommand = /^\/(?:side|btw)(?:\s+|$)/;

function WhiteboardItem({ id, open }: { id: string; open: () => void }) {
  const host = useHost();
  return (
    <Menu.Item onSelect={open}>
      <PencilRuler />
      Whiteboard{hasSketch(host, id) ? ", sketch saved" : ""}
    </Menu.Item>
  );
}

function composerApproval(mode: Conversation["options"][number]) {
  if (isFullAccess(mode.value)) return "Full access";
  const name = mode.choices.find((choice) => choice.id === mode.value)?.name || mode.value;
  return name.trim().toLowerCase() === "manual" ? undefined : name;
}

function PhoneModel({ thread, chat }: { thread: Thread; chat: Conversation }) {
  const providerName = useProviderName();
  const host = useHost();
  const { setNextModel } = useChatActions();
  const selected = useChats((s) => s.selected === thread.id);
  const { model, selectedId, current, next, level, summary, warning, mode } = modelSummary(
    chat,
    thread,
  );
  const approvals = mode && composerApproval(mode);
  const name = providerName(thread.provider);
  return (
    <small className="phone-model" title={[name, summary, approvals].filter(Boolean).join(" / ")}>
      <span className="phone-model-name">
        {host.platform.capabilities.chooseNextModel &&
        selected &&
        thread.sessionId &&
        model?.choices.length &&
        (chat.status === "ready" || chat.status === "working") ? (
          <select
            aria-label="Model for next message"
            value={selectedId}
            disabled={!!chat.applyingModel || !!chat.pendingModel || !!chat.modelError}
            onChange={(e) => void setNextModel(thread, e.target.value).catch(host.report)}
          >
            {!model.choices.some((choice) => choice.id === selectedId) && (
              <option value={selectedId} disabled>
                {current || "Select model"}
              </option>
            )}
            {model.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="model-label">
            {current ? (next ? "Next " + current : current) : name}
          </span>
        )}
        {current && level && <ModelEffort level={level} />}
      </span>
      {approvals && (
        <span className={warning ? "model-access-warning" : "model-access"}>
          {warning ? (
            <TriangleAlert size={13} aria-hidden />
          ) : (
            <ShieldCheck size={13} aria-hidden />
          )}
          <span className="model-label">{approvals}</span>
        </span>
      )}
    </small>
  );
}

/** The agent's confirmed approval mode, where people look before they send. */
function ApprovalMode({ chat, open }: { chat: Conversation; open: () => void }) {
  const mode = chat.options.find((o) => o.id === "mode");
  const name = mode && composerApproval(mode);
  if (!mode || !name) return null;
  const title = "Approvals: " + name;
  return (
    <button
      type="button"
      className={
        isFullAccess(mode.value)
          ? "text-action approval-mode full-access"
          : "text-action approval-mode"
      }
      title={title}
      aria-label={title}
      onClick={open}
    >
      <ShieldCheck size={13} aria-hidden />
      <span>{name}</span>
    </button>
  );
}

function UsageLimit({
  thread,
  chat,
  switchModel,
}: {
  thread: Thread;
  chat: Conversation;
  switchModel?: () => void;
}) {
  const { resolveQuota } = useChatActions();
  const providerName = useProviderName();
  const pause = thread.quotaPause!;
  const { resetAt, scheduled, handoff } = pause;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!resetAt || resetAt <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(resetAt - now, 60000));
    return () => clearTimeout(timer);
  }, [resetAt, now]);
  const at =
    resetAt && resetAt > now
      ? new Date(resetAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : undefined;
  const pending =
    pause.blocked || busy(chat) || !!chat.nextModel || !!chat.pendingModel || !!chat.modelError;
  return (
    <section className="queued usage-limit" role="alert">
      <strong>
        {handoff ? "Continue with " + providerName(thread.provider) : "Usage limit reached"}
      </strong>
      <div>
        {handoff
          ? "Continuing shares conversation history with this provider. Check access before sending."
          : scheduled
            ? at
              ? "Will resume automatically on " + at + "."
              : "Waiting for the server to resume."
            : at
              ? "Your allowance resets on " + at + "."
              : resetAt
                ? "The reported reset time has passed."
                : "The provider did not report a reset time."}
        {chat.nextModel && " Reset the Next model before resuming."}
        {chat.queue.length > 0 && " Queued messages stay paused."}
      </div>
      <div className="quota-actions">
        {scheduled ? (
          <button className="soft-btn" onClick={() => resolveQuota(thread, "cancelQuotaResume")}>
            Cancel automatic resume
          </button>
        ) : (
          <>
            {at && (
              <button
                className="soft-btn"
                disabled={pending}
                onClick={() => resolveQuota(thread, "scheduleQuotaResume")}
              >
                Resume at reset
              </button>
            )}
            {switchModel && (
              <button className="soft-btn" onClick={switchModel}>
                Switch model
              </button>
            )}
            <button
              className="soft-btn"
              disabled={pending || !thread.sessionId}
              onClick={() => resolveQuota(thread, "resumeQuota")}
            >
              {handoff
                ? "Share and continue"
                : pause.rejectedPosition != null
                  ? "Retry now"
                  : "Resume now"}
            </button>
            <button className="soft-btn" onClick={() => resolveQuota(thread, "dismissQuota")}>
              Dismiss
            </button>
          </>
        )}
      </div>
      {!switchModel && !scheduled && <small>Switch models on your computer.</small>}
    </section>
  );
}

function Steering({ thread, turn }: { thread: Thread; turn?: string }) {
  const { steer } = useChatActions();
  const [target, setTarget] = useState<string>();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const current = !!target && target === turn;
  if (!turn && !target) return null;
  async function sendDirection() {
    if (!target || !current || pending || !text.trim()) return;
    setPending(true);
    setError("");
    try {
      await steer(thread, target, text.trim());
      setTarget(undefined);
      setText("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Check the conversation before trying again.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog.Root
      open={!!target}
      onOpenChange={(open) => {
        if (pending) return;
        setError("");
        setText("");
        setTarget(open ? turn : undefined);
      }}
    >
      {turn && <Dialog.Trigger className="text-action">Steer</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className="shade approval-shade" />
        <Dialog.Content className="dialog approval-review steering">
          <Dialog.Title>Steer this turn</Dialog.Title>
          <Dialog.Description>
            Give the agent a direction while it works. Your draft and queue stay as they are.
          </Dialog.Description>
          <label className="queue-edit">
            Direction
            <textarea
              dir="auto"
              rows={3}
              value={text}
              maxLength={32000}
              readOnly={pending}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {error ? (
            <p role="alert">{error}</p>
          ) : !pending && !current ? (
            <p role="alert">
              This turn is no longer available. Copy your direction before closing.
            </p>
          ) : null}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={pending}>
              Cancel
            </Dialog.Close>
            <button
              type="button"
              className="primary-btn"
              disabled={!current || pending || !text.trim()}
              onClick={() => void sendDirection()}
            >
              {pending ? "Sending..." : "Send direction"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function InterruptedTask({
  thread,
  task,
}: {
  thread: Thread;
  task: NonNullable<Conversation["interruptedTask"]>;
}) {
  const { continueTask } = useChatActions();
  const [message, setMessage] = useState(task.message);
  return (
    <details className="agent-detail">
      <summary>Review interrupted task</summary>
      <div className="queue-edit">
        <small>
          The server stopped. Check what ran before starting a new turn. Earlier attachments stay
          out of this message.
        </small>
        <textarea
          dir="auto"
          aria-label="Continuation instructions"
          maxLength={32000}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
        <button
          className="soft-btn"
          disabled={!message.trim()}
          onClick={() => continueTask(thread, task.taskId, message.trim())}
        >
          Start continuation
        </button>
      </div>
    </details>
  );
}

interface Props {
  onSent?: () => void;
  replacePrompt?: React.Ref<(value: string | UserPrompt) => void>;
  onComment?: (step: import("./planComments").Step) => void;
  welcome?: boolean;
  visible?: boolean;
  modelPicker?: PickerVisibility;
  thread: Thread;
  chat: Conversation;
  onFiles?: () => void;
  sidePromptRef?: React.RefCallback<HTMLTextAreaElement>;
  onSideChat?: (draft: string, command?: string) => Promise<void>;
  onAgents?: () => void;
  onSetup?: () => void;
}

function DetectedProviders({ choose }: { choose: () => void }) {
  const host = useHost();
  const { detect, useDetected: enable, canInstall } = host.platform.agents;
  const [found, setFound] = useState<DetectedAgent[]>([]);
  const [pending, setPending] = useState("");
  const installing = useAgents((s) => s.installing);
  useEffect(() => {
    if (!detect || !enable || canInstall === false) return;
    let active = true;
    void detect().then(
      (list) => {
        if (active)
          setFound(
            list.filter((agent) =>
              detectedAction(host.agents.getState().all, agent.id, host.chats.getState().threads),
            ),
          );
      },
      () => {
        if (active) setFound([]);
      },
    );
    return () => {
      active = false;
    };
  }, [host, detect, enable, canInstall]);
  return (
    <>
      {enable &&
        found.map((agent) => (
          <button
            type="button"
            className="text-action"
            key={agent.id}
            disabled={!!pending || !!installing}
            onClick={() => {
              setPending(agent.id);
              void enable(agent)
                .then((result) => {
                  if (result !== "cancelled") setInstalled(host, result);
                })
                .catch(host.report)
                .finally(() => setPending(""));
            }}
          >
            {pending === agent.id
              ? "Setting up " + agent.name + "…"
              : agent.adapter
                ? "Use " + agent.name
                : "Set up " + agent.name}
          </button>
        ))}
      <button
        type="button"
        className="text-action"
        disabled={!!pending || !!installing}
        onClick={choose}
      >
        {found.length ? "Choose another agent" : "Choose an agent"}
      </button>
    </>
  );
}

export function Composer({
  onSent,
  replacePrompt,
  onComment,
  welcome,
  visible = true,
  modelPicker,
  thread: source,
  chat,
  onFiles,
  onAgents,
  onSetup,
  sidePromptRef,
  onSideChat,
}: Props) {
  const secondary = !!sidePromptRef;
  const host = useHost();
  const {
    chooseSuggestion,
    connect,
    denyWithNote,
    dismissPrompt,
    respond,
    retryPrompt,
    stop,
    submit,
  } = useChatActions();
  const recall = usePromptHistory(source, chat, visible);
  const { thread } = recall;
  const { id, draft } = thread;
  const { capabilities } = host.platform;
  const dictation = useDictation((s) => s.enabled);
  const configureAgents = capabilities.configureAgents && onAgents;
  const [folderPicker, setFolderPicker] = useState<Thread>();
  const inputId = secondary ? sideInputId(id) : "prompt";
  const { images } = chat;
  const { attach, reading, recovery } = useAttachments(thread, images);
  const editor = usePromptEditor(thread, images, inputId);
  const [reuse, reviewReuse] = useState<{
    entry: UserPrompt;
    thread: Thread;
    files: typeof images;
  }>();
  useImperativeHandle(replacePrompt, () => (value) => {
    if (typeof value === "string") return editor.replace(value);
    if (!images.length && !value.images?.length && !reading.length)
      return editor.replace(value.text);
    reviewReuse({ entry: value, thread, files: images });
  });
  const changed =
    reuse &&
    (!sameDraft(thread, reuse.thread) ||
      reuse.thread.provider !== thread.provider ||
      reuse.files.length !== images.length ||
      reuse.files.some((file, i) => file.id !== images[i]?.id) ||
      !chat.entries.includes(reuse.entry));
  async function replaceReviewedText() {
    if (!reuse || changed || offline || reading.length) return;
    // Release modal focus before the server update restores native selection.
    flushSync(() => reviewReuse(undefined));
    if (draft === reuse.entry.text) return;
    const cancel = editor.expectReplacement(reuse.entry.text);
    try {
      await host.platform.remote.syncDraft(id);
      await host.platform.remote.request({
        type: "thread",
        threadId: id,
        handoffPosition: thread.handoffPosition,
        action: {
          type: "setDraft",
          draft: reuse.entry.text,
          draftGeneration: thread.draftGeneration,
          reviewed: {
            draft,
            provider: thread.provider,
            files: thread.draftFiles ?? [],
            attachmentIds: images.map((file) => file.id),
          },
        },
      });
    } catch (error) {
      cancel();
      host.report(error);
    }
  }
  const reviews = dictationReviews(host);
  const speech = useStore(reviews.store, (state) => state[id]);
  const savingSpeech = speech?.phase === "saving";
  useEffect(() => {
    if (speech?.phase !== "transcribing" || !visible) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !document
          .getElementById(inputId)
          ?.closest(".composer-area")
          ?.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      speech.cancel();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [speech, visible, inputId]);
  const localPicker = useState(false);
  const pickerVisibility = modelPicker ?? localPicker;
  const [sharing, setSharing] = useState<{
    source: string;
    ids: string[];
    layout: Thread["draftFiles"];
  }>();
  const [shareResult, setShareResult] = useState<string>();
  useEffect(() => setShareResult(undefined), [id, thread.draftGeneration]);
  if (sharing && sharing.source !== shareKey(thread)) setSharing(undefined);
  function reviewFiles() {
    setShareResult(undefined);
    setSharing({
      source: shareKey(thread),
      ids: images.map((file) => file.id),
      layout: thread.draftFiles,
    });
  }
  const canShare = useChats(
    (s) => !!images.length && !thread.archived && !!shareTargets(thread, s.threads).length,
  );
  const [account, setAccount] = useState(false);
  const [tools, setTools] = useState<{ id: string; hash?: string; panel?: PromptPanel }>();
  const open = tools?.id === id;
  const [board, setBoard] = useState<{ id: string; access?: boolean }>();
  const requestedBoard = useChats((s) => s.openBoard === id);
  useEffect(() => {
    if (!requestedBoard) return;
    host.chats.setState({ openBoard: undefined });
    setBoard({ id, access: true });
  }, [host, id, requestedBoard]);
  const attachMenu = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setTools((previous) => (previous?.id === id ? previous : undefined));
    setSharing(undefined);
    reviewReuse(undefined);
    setBoard((previous) => (previous?.id === id ? previous : undefined));
    if (secondary) return;
    function reviewLink() {
      const hash = location.hash;
      if (!hash.startsWith(promptPrefix)) return;
      history.replaceState(history.state, "", location.pathname + location.search);
      setTools({ id, hash });
    }
    reviewLink();
    window.addEventListener("hashchange", reviewLink);
    return () => window.removeEventListener("hashchange", reviewLink);
  }, [id, secondary]);
  const commands = chat.commands.filter(
    (c) => thread.sideChat || !sideCommand.test(commandText(c.name)),
  );
  if (onSideChat)
    commands.push(
      { name: "side", description: "Ask in a side chat", hint: "" },
      { name: "btw", description: "Ask in a side chat", hint: "" },
    );
  const suggestions = usePromptSuggestions(thread, commands, inputId, !!onSideChat, editor);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const plainPaste = useRef(false);
  const composer = useRef<HTMLDivElement>(null);
  const { phoneInput, sendKey } = useSendKeys();
  const touch = window.matchMedia("(pointer: coarse)").matches || phoneInput;
  const working = busy(chat);
  const stoppable = working && !chat.applyingModel;
  const ticket = chat.uncertainPrompt;
  const agents = useAgents((state) => state.all);
  const hasProvider = agents.some((agent) => agent.enabled && agent.id === thread.provider);
  const offline = useChats((s) => s.disconnected);
  const [choice, setChoice] = useState<{
    thread: string;
    model: string;
    name: string;
    state: "waiting" | "accepted" | "failed";
  }>();
  const [sendNotice, setSendNotice] = useState<{
    thread: string;
    generation: Thread["draftGeneration"];
    reason?: string;
    model?: string;
  }>();
  const local = choice?.thread === id ? choice : undefined;
  const waiting = local?.state === "waiting";
  const pending = waiting ? local.model : !chat.applyingModel && chat.pendingModel;
  const modelError =
    chat.modelError ??
    (local?.state === "failed" && !pending
      ? "Could not apply " + local.name + ". Choose a model before sending."
      : undefined);
  const model = chat.options.find((option) => option.id === "model");
  const applying = pending && (local?.model === pending ? local.name : modelName(model, pending));
  const hasDraft = !!draft.trim() || images.length > 0;
  const notice =
    sendNotice?.thread === id && sendNotice.generation === thread.draftGeneration
      ? sendNotice
      : undefined;
  const retry = phoneInput
    ? "Tap Send when ready."
    : "Press " + (sendKey === "mod-enter" ? keyLabel("Ctrl+Enter") : "Enter") + " to send.";
  const status = applying
    ? "Applying " + applying + "…" + (notice ? " Message not sent." : "")
    : notice &&
      !offline &&
      (notice.reason ||
        (model && model.value === notice.model && chat.status === "ready"
          ? modelName(model, model.value) + " ready. " + retry
          : "Message not sent. Check the model before sending."));
  function choosing(model: string, name: string, request: Promise<unknown>) {
    const selection = { thread: id, model, name, state: "waiting" as const };
    setChoice(selection);
    setSendNotice(undefined);
    // Rust publishes the selection before acknowledging it. Cover the interval
    // between the click and that first update, including a very fast Done.
    function finish(state: "accepted" | "failed") {
      setChoice((current) => (current === selection ? { ...selection, state } : current));
    }
    void request.then(
      () => finish("accepted"),
      () => finish("failed"),
    );
  }
  function modelBlocked(reason: string) {
    setSendNotice({
      thread: id,
      generation: thread.draftGeneration,
      reason,
    });
  }
  const checkout = useDraftCheckout(
    thread,
    !secondary &&
      thread.newWorktree !== undefined &&
      !thread.parentId &&
      !thread.setup &&
      !thread.worktreeProposal &&
      !thread.archived,
  );
  const ready =
    !chat.defaultError &&
    !savingSpeech &&
    !pending &&
    !modelError &&
    !offline &&
    hasProvider &&
    !thread.worktreeProposal &&
    !reading.length &&
    !recovery.length;
  // A shared main draft keeps its destination even in a viewer without side chats.
  const side = !thread.sideChat && !chat.suggestedDraftId && sideCommand.exec(draft.trim());
  const sideBlocked = side && !onSideChat;
  const sendStatus = !sideBlocked
    ? status
    : secondary
      ? "Open this thread in the main view to start a side chat."
      : images.length
        ? "Open a side chat on your computer and attach the files there."
        : "Start a side chat on your computer. Remove " + side[0].trim() + " to send here.";
  const canSubmit = ready && hasDraft && !sideBlocked;
  const request = chat.permissions[0];
  const queueing = !!chat.applyingModel || (working && !preparing(chat)) || chat.paused || !!ticket;
  const delivery = useQueueDelivery(thread, chat, !!side);
  const steerTurn = stoppable && !preparing(chat) ? delivery.steerTurn : undefined;
  const { steerWhileBusy } = delivery;
  const steering = canSubmit && !!steerTurn && steerWhileBusy;
  const canSend = canSubmit && !steering;
  const canSuggest = ready && !draft && !images.length && !queueing && !chat.queue.length;
  const [dismissed, setDismissed] = useState<string>();
  const prediction =
    canSuggest && chat.status === "ready" && chat.suggestions?.[0]?.id !== dismissed
      ? chat.suggestions?.[0]
      : undefined;
  function suggestionLabel(item: NonNullable<Conversation["suggestions"]>[number]) {
    return (
      (item.text || "Review attachment") +
      (item.attachments ? " · " + item.attachments + " attached" : "")
    );
  }
  function accept(suggestionId: string) {
    void chooseSuggestion(thread, suggestionId);
    document.getElementById(inputId)?.focus();
  }
  const moreSuggestions = (chat.suggestions?.length ?? 0) > 1;
  const question = request?.type === "question" ? questionDrafts(host).get(id) : undefined;
  const [sending, setSending] = useState(false);
  const [blocked, setBlocked] = useState<string>();
  function send() {
    sendDraft(false);
  }
  function sendDraft(opposite: boolean, confirmCopy = false) {
    if (checkout.review && !confirmCopy) return;
    if (!hasProvider && (draft.trim() || images.length)) setBlocked(id);
    if (pending && hasDraft && !sending)
      setSendNotice({ thread: id, generation: thread.draftGeneration, model: pending });
    if (!canSubmit || sending) return;
    if (opposite && !steerTurn && !steerWhileBusy) {
      modelBlocked(
        "This message can't steer the current turn. Choose Queue message to send it later.",
      );
      return;
    }
    recall.commit();
    setSendNotice(undefined);
    setBlocked(undefined);
    setSending(true);
    suggestions.dismiss();
    async function sendTo(destination: typeof thread | undefined) {
      if (!destination) return;
      const accepted = await submit(destination, thread.draftFiles?.length ? draft : draft.trim(), {
        steerTurn: (opposite ? !steerWhileBusy : steerWhileBusy) ? steerTurn : undefined,
        attachmentIds: images.map((image) => image.id),
        suggestedDraftId: chat.suggestedDraftId,
        shown: destination === thread ? chat : host.chats.getState().chats[id],
        onModelBlocked: modelBlocked,
      });
      if (accepted) onSent?.();
    }
    const sendingPrompt =
      side && onSideChat
        ? onSideChat(draft.trim().slice(side[0].length), draft)
        : checkout.selected
          ? checkout.prepare().then(sendTo)
          : sendTo(thread);
    void sendingPrompt.finally(() => {
      setSending(false);
    });
  }
  function phraseAction(text: string) {
    // Never replace work in progress. A side chat command also needs a draft to review.
    if (checkout.selected || !ready || hasDraft || sideCommand.test(text.trimStart()))
      return "Insert";
    return queueing ? "Queue" : "Send";
  }
  function sendPhrase(text: string) {
    if (phraseAction(text) === "Insert") {
      insertText(inputId, text);
      return;
    }
    if (sending) return;
    setSending(true);
    void submit(thread, text, { emptyDraft: true, shown: chat, onModelBlocked: modelBlocked })
      .then((accepted) => {
        if (accepted) onSent?.();
      })
      .finally(() => {
        setSending(false);
      });
  }
  return (
    <div className="composer-area">
      <div className="composer-panels">
        {!hasProvider && (
          <div className="provider-setup row" role="status">
            {blocked === id && (draft.trim() || images.length > 0) && (
              <span>Message not sent. Your draft is still here.</span>
            )}
            {!configureAgents ? (
              "Open this thread on your computer to choose or enable an agent."
            ) : !agents.length ? (
              <DetectedProviders choose={configureAgents} />
            ) : (
              <>
                {agents.some((agent) => agent.id === thread.provider)
                  ? "Enable this agent to continue."
                  : agents.some((agent) => agent.enabled)
                    ? "Select a model to start chatting."
                    : "Choose an agent before sending."}
                <button type="button" className="text-action" onClick={onAgents}>
                  Agent Providers
                </button>
              </>
            )}
          </div>
        )}
        {hasProvider && (
          <AgentFailure
            thread={thread}
            chat={chat}
            signIn={() => setAccount(true)}
            onAgents={onAgents}
            onSetup={onSetup}
            switchAgent={configureAgents ? () => pickerVisibility[1](true) : undefined}
          />
        )}
        {account && <AgentAccount thread={thread} close={() => setAccount(false)} />}
        {request?.type === "question" && (
          <Question
            key={question?.key ?? request.requestId}
            request={request}
            id={id}
            draft={question}
          />
        )}
        {request?.type === "permission" && (
          <Approval
            key={request.requestId}
            request={request}
            workspace={thread.workspace}
            onComment={onComment}
            onAnswer={(option) => respond(id, request.requestId, option)}
            onDeny={
              request.canDenyWithNote
                ? (note) => denyWithNote(thread, request.requestId, note)
                : undefined
            }
          />
        )}
        {capabilities.controlSessions &&
          chat.interruptedTask &&
          !working &&
          !ticket &&
          !chat.queue.length && (
            <InterruptedTask
              key={`${chat.interruptedTask.taskId}:${thread.provider}`}
              thread={thread}
              task={chat.interruptedTask}
            />
          )}
        {thread.quotaPause && !thread.archived && !ticket && !working && (
          <UsageLimit
            key={thread.quotaPause.id}
            thread={thread}
            chat={chat}
            switchModel={configureAgents ? () => pickerVisibility[1](true) : undefined}
          />
        )}
        {ticket && !working && (
          <div className="queued" role="alert">
            <small>
              Delivery is uncertain. Check the session first. Retrying may run the prompt twice if
              the agent no longer remembers it.
            </small>
            {!capabilities.controlSessions ? (
              <span> Review delivery on your computer.</span>
            ) : (
              <div className="row">
                <button className="soft-btn" onClick={() => retryPrompt(id, ticket)}>
                  Retry same prompt
                </button>
                <button className="soft-btn" onClick={() => dismissPrompt(id, ticket)}>
                  Dismiss retry
                </button>
              </div>
            )}
          </div>
        )}
        {!secondary && <RecoveredDrafts />}
        <PromptQueue key={id} id={id} chat={chat} />
        {speech && (
          <div className="queued speech-review">
            {speech.phase === "review" ? (
              <>
                <strong role="status">Dictation ready</strong>
                <p dir="auto">{speech.words.text}</p>
                {speech.error && <p role="alert">{speech.error}</p>}
                <div className="row">
                  <button
                    className="soft-btn"
                    disabled={offline || thread.archived}
                    onClick={() => void editor.addSpeech(speech.words, thread)}
                  >
                    Add to draft
                  </button>
                  <button className="text-action" onClick={() => reviews.clear(id)}>
                    Discard
                  </button>
                </div>
              </>
            ) : (
              <div className="row">
                <span role="status">
                  {speech.phase === "failed"
                    ? speech.message
                    : savingSpeech
                      ? "Adding dictation…"
                      : "Transcribing…"}
                </span>
                {speech.phase === "transcribing" && (
                  <button className="text-action" onClick={speech.cancel}>
                    Cancel dictation
                  </button>
                )}
                {speech.phase === "failed" && (
                  <button className="text-action" onClick={() => reviews.clear(id)}>
                    Dismiss
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {suggestions.popup}
        <PinnedPhrases
          key={"phrases-" + id}
          draft={draft}
          action={phraseAction}
          onUse={sendPhrase}
        />
      </div>
      <div className="composer-frame">
        {welcome && <PromptGrass id={id} />}
        <div
          ref={composer}
          className="composer"
          data-dragging={dragging}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (event.dataTransfer.files.length) {
              recall.commit();
              attach(event.dataTransfer.files);
            }
          }}
        >
          {(!!editor.unplaced.length || !!reading.length) && (
            <PromptAttachments id={id} images={editor.unplaced} reading={reading} />
          )}
          {recovery}
          <PastePreview thread={thread} images={images} />
          {reuse && reuse.thread.id === id && (
            <Dialog.Root open onOpenChange={() => reviewReuse(undefined)}>
              <Dialog.Portal>
                <Dialog.Overlay className="shade" />
                <Dialog.Content
                  className="dialog settle-dialog"
                  onKeyDown={(e) => e.stopPropagation()}
                  onCloseAutoFocus={(event) => {
                    if (document.activeElement?.id === inputId) event.preventDefault();
                  }}
                >
                  <Dialog.Title>Reuse prompt text?</Dialog.Title>
                  <Dialog.Description>
                    Replace the draft text without sending a message. You can undo this edit.
                  </Dialog.Description>
                  {!!reuse.entry.images?.length && (
                    <p>
                      Original files won’t be added
                      <br />
                      <strong dir="auto">
                        {reuse.entry.images.map((file) => file.name || file.mimeType).join(", ")}
                      </strong>
                    </p>
                  )}
                  {!!reuse.files.length && (
                    <p>
                      These files will stay attached
                      <br />
                      <strong dir="auto">
                        {[
                          ...editor.projection.labels.map((label) => label.name),
                          ...editor.unplaced.map((file) => file.name || file.mimeType),
                        ].join(", ")}
                      </strong>
                    </p>
                  )}
                  {changed && (
                    <p role="alert">The conversation changed. Review the draft and try again.</p>
                  )}
                  {!!reading.length && <p role="status">Wait for files to finish attaching.</p>}
                  <div className="row">
                    <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
                    <button
                      className="primary-btn"
                      disabled={changed || !!reading.length || offline}
                      onClick={replaceReviewedText}
                    >
                      {reuse.files.length ? "Replace text and keep files" : "Reuse text only"}
                    </button>
                  </div>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          )}
          {(sharing || shareResult) && (
            <small role="status" aria-atomic="true" className="share-result">
              {shareResult}
            </small>
          )}
          {sharing && (
            <ShareAttachments
              thread={thread}
              images={images}
              files={sharing.ids}
              layout={sharing.layout}
              reading={!!reading.length}
              review={reviewFiles}
              close={(result, returnFocus = true) => {
                setSharing((current) => (current === sharing ? undefined : current));
                setShareResult(result);
                if (returnFocus) attachMenu.current?.focus();
              }}
            />
          )}
          {open && (
            <PromptTools
              key={id + tools.panel + tools.hash}
              thread={thread}
              inputId={inputId}
              stash={chat.stash ?? []}
              hash={tools.hash}
              panel={tools.panel}
              close={() => setTools(undefined)}
            />
          )}
          {checkout.controls(() => sendDraft(false, true), !canSend || sending)}
          {chat.defaultError && (
            <div role="alert" className="model-notice model-error">
              {chat.defaultError}
              {configureAgents && chat.defaultRevision && (
                <button
                  type="button"
                  className="text-action"
                  onClick={() =>
                    void host.platform.remote
                      .request({
                        type: "thread",
                        threadId: id,
                        handoffPosition: thread.handoffPosition,
                        action: { type: "useAgentSettings", revision: chat.defaultRevision! },
                      })
                      .catch(host.report)
                  }
                >
                  Use current settings
                </button>
              )}
            </div>
          )}
          <div
            className="prompt-editor"
            data-hint={prediction && !touch ? (moreSuggestions ? "more" : "tab") : undefined}
          >
            <PromptInput
              phoneInput={phoneInput}
              sendKey={sendKey}
              onSend={send}
              key={editor.history.key}
              id={inputId}
              data-thread={id}
              placeholder={
                prediction && !touch
                  ? suggestionLabel(prediction).replace(/\s+/g, " ")
                  : "Ask anything…"
              }
              aria-label={secondary ? "Side message" : "Message"}
              autoFocus={editor.history.key === 0 ? !secondary : editor.history.focused}
              ref={editor.history.key === 0 ? sidePromptRef : undefined}
              aria-description={
                prediction
                  ? touch
                    ? "Tap the suggestion to insert it, or press Tab. Escape dismisses it."
                    : "Press Tab to review the suggestion or Escape to dismiss it."
                  : undefined
              }
              onScroll={(e) => editor.scroll(e.currentTarget)}
              {...suggestions.attributes}
              onKeyDownCapture={(event) => {
                plainPaste.current =
                  event.shiftKey &&
                  (event.ctrlKey || event.metaKey) &&
                  event.key.toLowerCase() === "v";
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === "Enter" && event.altKey) {
                  event.stopPropagation();
                  return;
                }
                if (
                  event.key === "Enter" &&
                  queueing &&
                  (event.ctrlKey || event.metaKey) &&
                  (phoneInput || sendKey === "mod-enter" ? event.shiftKey : !event.shiftKey)
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!event.repeat) sendDraft(true);
                  return;
                }
                if (!suggestions.popup && !reading.length && !sending) recall.key(event);
              }}
              onBlur={(event) => {
                plainPaste.current = false;
                if (!event.relatedTarget || event.relatedTarget !== suggestions.searchBox.current)
                  suggestions.dismiss();
              }}
              onClick={(e) => suggestions.update(editor.selection(e.currentTarget))}
              onCompositionEnd={(e) => suggestions.update(editor.selection(e.currentTarget))}
              onKeyUp={(e) => {
                plainPaste.current = false;
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                  suggestions.update(editor.selection(e.currentTarget));
              }}
              onChange={(event) => {
                const edit = editor.change(
                  event.currentTarget,
                  (event.nativeEvent as InputEvent).inputType,
                );
                if (!edit) return;
                recall.edit(edit.draft, (event.nativeEvent as InputEvent).inputType);
                if (sendNotice && !event.currentTarget.value) setSendNotice(undefined);
                const draft = edit.draft;
                if ((event.nativeEvent as InputEvent).isComposing) suggestions.dismiss();
                else suggestions.update(edit);
                // Overlap startup with composing. The draft stays here until Send.
                const firstInput =
                  !thread.draft.trim() &&
                  draft.trim() &&
                  localAgent(thread.provider) !== undefined &&
                  !thread.setup &&
                  !thread.sessionId &&
                  !thread.pendingSession &&
                  !chat.entries.length;
                if (
                  hasProvider &&
                  (draft === "/" || firstInput) &&
                  chat.status === "idle" &&
                  !chat.queue.length
                )
                  void connect(id);
              }}
              onPaste={(event) => {
                const clip = event.clipboardData;
                const plain = clip.getData("text/plain");
                if (plainPaste.current && plain) {
                  plainPaste.current = false;
                  return;
                }
                const cells =
                  plain && (plain.includes("\t") || /<table\b/i.test(clip.getData("text/html")));
                if (
                  !clip.files.length ||
                  (cells && Array.from(clip.files).every((file) => file.type.startsWith("image/")))
                ) {
                  const hash = pastedPromptHash(plain);
                  if (hash) {
                    event.preventDefault();
                    setTools({ id, hash });
                  } else if (plain.length >= pasteThreshold / 3) {
                    const file = new PastedText(plain);
                    if (file.size >= pasteThreshold) {
                      event.preventDefault();
                      const { at, before } = editor.remember(event.currentTarget);
                      recall.commit();
                      attach([file], at, before);
                    }
                  }
                  return;
                }
                event.preventDefault();
                const { at, before } = editor.remember(event.currentTarget);
                recall.commit();
                attach(event.clipboardData.files, at, before);
              }}
              intercept={(event) => {
                if (suggestions.handleKey(event)) return true;
                if (
                  prediction &&
                  !event.shiftKey &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey
                ) {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setDismissed(prediction.id);
                    return true;
                  }
                  if (event.key === "Tab") {
                    event.preventDefault();
                    if (!event.repeat) accept(prediction.id);
                    return true;
                  }
                }
                return false;
              }}
            />
            {editor.decoration}
            {prediction && (
              <div className="prompt-prediction row" data-touch={touch || undefined}>
                <button
                  type="button"
                  aria-keyshortcuts={ariaKeys("Tab")}
                  aria-label={
                    (touch ? "Insert suggestion: " : "Tab to review ") + suggestionLabel(prediction)
                  }
                  title={touch ? undefined : "Review suggestion (Tab)"}
                  onClick={() => accept(prediction.id)}
                >
                  {touch ? (
                    <>
                      <bdi>{suggestionLabel(prediction)}</bdi>
                      <ArrowUpLeft size={16} aria-hidden />
                    </>
                  ) : (
                    <kbd>Tab</kbd>
                  )}
                </button>
                {moreSuggestions && (
                  <Menu.Root modal={false}>
                    <Menu.Trigger
                      className="icon"
                      aria-label="More suggestions"
                      title="More suggestions"
                    >
                      <Ellipsis />
                    </Menu.Trigger>
                    <Menu.Portal>
                      <Menu.Content className="popup" align="end" sideOffset={6}>
                        {chat.suggestions?.slice(1).map((item) => (
                          <Menu.Item key={item.id} onSelect={() => accept(item.id)}>
                            <bdi>{suggestionLabel(item)}</bdi>
                          </Menu.Item>
                        ))}
                      </Menu.Content>
                    </Menu.Portal>
                  </Menu.Root>
                )}
              </div>
            )}
          </div>
          {!pickerVisibility[0] && modelError && (
            <div role="alert" className="model-notice model-error">
              {configureAgents ? modelError : "Choose a model on your computer before sending."}
            </div>
          )}
          {!pickerVisibility[0] && !modelError && sendStatus && (
            <div role="status" className="model-notice">
              {sendStatus}
            </div>
          )}
          <div className="compose-tools row">
            {folderPicker?.id === id && folderPicker.workspace === thread.workspace && (
              <FilePicker
                action="folder"
                workspace={thread.workspace}
                close={() => setFolderPicker(undefined)}
                choose={(path) => {
                  setFolderPicker(undefined);
                  insertText(inputId, JSON.stringify(path));
                }}
              />
            )}
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              onChange={(event) => {
                if (event.currentTarget.files) {
                  recall.commit();
                  attach(event.currentTarget.files);
                }
                event.currentTarget.value = "";
              }}
            />
            <Menu.Root>
              <Menu.Trigger ref={attachMenu} className="icon" aria-label="Attach" title="Attach">
                <Paperclip />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content
                  className="popup"
                  align="start"
                  sideOffset={8}
                  onCloseAutoFocus={preserveNewFocus}
                >
                  <Menu.Label>Prompt shortcuts</Menu.Label>
                  <div className="prompt-hints">
                    / commands · $ skills{capabilities.browseProject && " · @ files and chats"}
                    {capabilities.manageHost && " · # pull requests"}
                  </div>
                  <Menu.Separator />
                  <Menu.Item onSelect={() => picker.current?.click()}>
                    <ImagePlus />
                    Attach images, audio or documents
                  </Menu.Item>
                  {capabilities.browseProject && (
                    <Menu.Item
                      onSelect={async () => {
                        if (!host.platform.chooseFolder) return setFolderPicker(thread);
                        const input = document.getElementById(inputId);
                        try {
                          const path = await host.platform.chooseFolder();
                          if (
                            path &&
                            input?.isConnected &&
                            input === document.getElementById(inputId) &&
                            input.dataset.thread === id
                          )
                            insertText(inputId, JSON.stringify(path));
                        } catch (error) {
                          host.report(error);
                        }
                      }}
                    >
                      <FolderOpen />
                      Folder…
                    </Menu.Item>
                  )}
                  <WhiteboardItem id={id} open={() => setBoard({ id })} />
                  {capabilities.shareAttachments && !!images.length && !sharing && (
                    <Menu.Item disabled={!canShare || !!reading.length} onSelect={reviewFiles}>
                      <Forward />
                      Share files
                    </Menu.Item>
                  )}
                  {capabilities.browseProject && onFiles && (
                    <Menu.Item onSelect={() => onFiles()}>
                      <FilePlus2 />
                      Reference a project file
                    </Menu.Item>
                  )}
                  <Menu.Item onSelect={() => setTools({ id, panel: "Stash" })}>
                    <Archive />
                    Stash{chat.stash?.length ? ", " + chat.stash.length + " saved" : ""}
                  </Menu.Item>
                  {capabilities.copyPromptLink && (
                    <Menu.Item onSelect={() => setTools({ id, panel: "Prompt link" })}>
                      <Link2 />
                      Prompt link
                    </Menu.Item>
                  )}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
            <div className="spacer" />
            {configureAgents && <ApprovalMode chat={chat} open={() => pickerVisibility[1](true)} />}
            {capabilities.previewHtml &&
              /^\s*<(?:!doctype|html|body|svg|div|style|script)\b/i.test(draft) && (
                <button
                  aria-label="Preview HTML"
                  title="Preview HTML without sending"
                  className="icon"
                  onClick={() => preview(host, draft, "Draft preview")}
                >
                  <MonitorPlay />
                </button>
              )}
            {!configureAgents
              ? hasProvider && <PhoneModel thread={thread} chat={chat} />
              : agents.length > 0 && (
                  <ModelPicker
                    key={id}
                    anchor={composer}
                    thread={thread}
                    chat={
                      waiting
                        ? { ...chat, pendingModel: local.model }
                        : modelError
                          ? { ...chat, modelError }
                          : chat
                    }
                    onAgents={configureAgents}
                    promptId={inputId}
                    visibility={pickerVisibility}
                    onChoosing={choosing}
                  />
                )}
            {capabilities.dictation && dictation && (
              <DictationButton
                key={JSON.stringify([id, thread.handoffPosition, visible, tools?.hash])}
                inputId={inputId}
                inputKey={editor.history.key}
                threadId={id}
                addSpeech={editor.addSpeech}
                disabled={!!speech}
              />
            )}
            <Steering
              key={JSON.stringify([id, thread.provider, thread.handoffPosition])}
              thread={thread}
              turn={
                !offline && hasProvider && chat.status === "working" && !request
                  ? chat.steeringTurn
                  : undefined
              }
            />
            {stoppable && (
              <button
                className="icon stop"
                aria-label={chat.importing ? "Cancel import" : "Stop"}
                title={
                  chat.importing
                    ? "Cancel import (Esc)"
                    : chat.status === "stopping"
                      ? "Disconnect"
                      : "Stop (Esc)"
                }
                onClick={() => stop(id)}
              >
                {chat.importing ? <X /> : <Square fill="currentColor" />}
              </button>
            )}
            {touch && canSubmit && steerTurn && (
              <button
                type="button"
                className="text-action"
                disabled={sending}
                onClick={() => sendDraft(true)}
              >
                {steering ? "Queue" : "Send now"}
              </button>
            )}
            {steering && (
              <button
                className="send"
                aria-label="Steer with message"
                title="Steer with message"
                aria-busy={sending}
                disabled={sending}
                onClick={send}
              >
                <Forward />
              </button>
            )}
            {(!stoppable || canSend || preparing(chat)) && (
              <SendButton
                queueing={queueing}
                sending={sending}
                title={
                  reading.length
                    ? "Attaching files"
                    : offline
                      ? host.id
                        ? "Reconnecting to the linked computer"
                        : "Reconnecting to Tuki"
                      : !hasProvider
                        ? agents.length
                          ? "Select a model before sending"
                          : "Choose an agent before sending"
                        : queueing
                          ? "Queue message"
                          : "Send message"
                }
                disabled={!canSend || sending || checkout.review}
                onClick={() => send()}
              />
            )}
          </div>
        </div>
      </div>
      {board?.id === id && (
        <Whiteboard
          key={id}
          thread={thread}
          access={board.access}
          attach={attach}
          close={() => setBoard(undefined)}
          returnFocus={() => attachMenu.current?.focus()}
        />
      )}
    </div>
  );
}
