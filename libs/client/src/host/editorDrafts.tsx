import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createStore, useStore } from "zustand";
import { perHost, useHost, type Host } from "./host";

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// A browser only needs a listener while a change could be lost. Electron owns its window lifecycle.
let pending = 0;
export function hasUnsavedEdits() {
  return pending > 0;
}
function track(add: boolean) {
  pending += add ? 1 : -1;
  if (!document.documentElement.hasAttribute("data-warn-before-unload")) return;
  if (add) {
    if (pending === 1) window.addEventListener("beforeunload", warn);
  } else if (pending === 0) window.removeEventListener("beforeunload", warn);
}

// One store per kind of draft. The caller supplies the identity of the edited item.
// Keep values in this viewer only, including while its panel is unmounted.
export function editorDrafts<T>({ warnOnClose = true } = {}) {
  const storeFor = perHost(({ lifetime }) => {
    const store = createStore(() => new Map<string, T>());
    // An ended viewer can never show these edits again. Ignore late saves too.
    if (lifetime.signal.aborted) return store;
    const unsubscribe = store.subscribe((next, current) => {
      if (warnOnClose && (next.size === 0) !== (current.size === 0)) track(!!next.size);
    });
    lifetime.signal.addEventListener(
      "abort",
      () => {
        unsubscribe();
        if (warnOnClose && store.getState().size) track(false);
        store.setState(new Map(), true);
      },
      { once: true },
    );
    return store;
  });
  function update(
    host: Host,
    key: string,
    value: T | undefined,
    ...expected: [] | [T | undefined]
  ) {
    if (host.lifetime.signal.aborted) return;
    const store = storeFor(host);
    const current = store.getState();
    if (current.get(key) === value) return;
    // A save or discard can finish after this editor has been reopened.
    if (expected.length && current.get(key) !== expected[0]) return;
    const next = new Map(current);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    store.setState(next, true);
  }
  function useDraft(key: string) {
    const host = useHost();
    const store = storeFor(host);
    const saved = useStore(store, (s) => s.get(key));
    const write = useCallback(
      (value: T | undefined, ...expected: [] | [T | undefined]) =>
        update(host, key, value, ...expected),
      [host, key],
    );
    // A new item acquires its permanent ID only after the first successful save.
    function moveTo(id: string, expected: T) {
      if (host.lifetime.signal.aborted) return;
      const current = store.getState();
      if (current.get(key) !== expected || current.has(id)) return;
      const next = new Map(current);
      next.delete(key);
      next.set(id, expected);
      store.setState(next, true);
    }
    const read = useCallback(() => store.getState().get(key), [store, key]);
    return [saved, write, read, moveTo] as const;
  }
  function useAll(enabled = true) {
    const host = useHost();
    const drafts = useStore(storeFor(host), (all) => (enabled ? all : undefined));
    if (!drafts) return [];
    return Array.from(drafts, ([key, value]) => ({
      key,
      value,
      discard: () => update(host, key, undefined, value),
    }));
  }
  function useCount() {
    return useStore(storeFor(useHost()), (drafts) => drafts.size);
  }
  return Object.assign(useDraft, { useAll, useCount });
}

export function useUnsavedWarning(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    track(true);
    return () => track(false);
  }, [dirty]);
}

export function useDiscard(
  dirty: boolean,
  retained = false,
  modal?: {
    container: React.RefObject<HTMLDialogElement | null>;
    returnFocus: React.RefObject<HTMLElement | null>;
  },
) {
  const [action, setAction] = useState<{ discard: () => void; target?: string }>();
  useUnsavedWarning(dirty && !retained);
  function confirm(discard: () => void, changed = dirty, target?: string) {
    if (changed) setAction({ discard, target });
    else discard();
  }
  const cancel = () => setAction(undefined);
  const dialog = action && (
    <Dialog.Root open onOpenChange={cancel}>
      <Dialog.Portal container={modal?.container.current}>
        <Dialog.Overlay className="shade discard-shade" />
        <Dialog.Content
          className={
            action.target ? "dialog discard-changes ws-confirm ws-review" : "dialog discard-changes"
          }
          onKeyDown={(e) => e.stopPropagation()}
          onCloseAutoFocus={() => modal?.returnFocus.current?.focus()}
        >
          <Dialog.Title>Discard changes?</Dialog.Title>
          <Dialog.Description>
            {action.target && (
              <>
                <bdi>{action.target}</bdi>
                <br />
              </>
            )}
            Your unsaved changes will be lost.
          </Dialog.Description>
          <div className="row">
            <button data-tooltip="" type="button" className="soft-btn" onClick={cancel}>
              Keep editing
            </button>
            <button
              data-tooltip=""
              type="button"
              className="primary-btn"
              onClick={() => {
                cancel();
                action.discard();
              }}
            >
              Discard changes
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  return { confirm, dialog };
}

// For forms with native, named controls compare values, including changes reverted by hand.
export function useFormDiscard(controlledValue?: string) {
  const element = useRef<HTMLFormElement | null>(null);
  const initial = useRef("");
  const [dirty, setDirty] = useState(false);
  const guard = useDiscard(dirty);
  const ref = useCallback((form: HTMLFormElement | null) => {
    element.current = form;
    if (form) initial.current = JSON.stringify([...new FormData(form)]);
    setDirty(false);
  }, []);
  // Some controls update a named field through React instead of firing a native change.
  useLayoutEffect(() => {
    if (element.current)
      setDirty(JSON.stringify([...new FormData(element.current)]) !== initial.current);
  }, [controlledValue]);
  return {
    ...guard,
    form: {
      ref,
      onChange: (event: React.FormEvent<HTMLFormElement>) =>
        setDirty(JSON.stringify([...new FormData(event.currentTarget)]) !== initial.current),
    },
  };
}
