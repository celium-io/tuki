import { definePreview } from "@storybook/react-vite";
import { createElement, useLayoutEffect, useState, type ReactNode } from "react";
import { addons } from "storybook/preview-api";
import { configure, expect } from "storybook/test";
import { setInstalled } from "../src/agents/agents";
import { useModelSort } from "../src/chat/codingScores";
import { useDictation } from "../src/chat/dictation";
import "../src/style.css";
import { localHost } from "../src/host/host";

// The runner loads one story per document. Only the mount guard needs the pinned
// Interactions event format. Never send the recorder's arguments to Electron.
type Interaction = {
  storyId: string;
  id: string;
  method: string;
  status: string;
  path: (string | { __callId__: string })[];
  args: unknown[];
};
const elements = new Map<string, { id: string; localName: string }>();
const assertions: { method: string; target?: string }[] = [];
let current: string | undefined;
let outcome: Record<string, unknown> = {};
const channel = addons.getChannel();
channel.on("storybook/instrumenter/call", (call: Interaction) => {
  if (call.storyId !== current || call.status !== "done") return;
  if (call.method === "expect") {
    const subject = call.args[0] as { __element__?: { id: string; localName: string } } | undefined;
    if (subject?.__element__) elements.set(call.id, subject.__element__);
  }
  if (!call.method.startsWith("to")) return;
  const parent = call.path.find((part) => typeof part !== "string");
  const element = parent && elements.get(parent.__callId__);
  assertions.push({
    method: call.method,
    target: element?.id === "storybook-root" ? "storybook-root" : element?.localName,
  });
});
channel.on("storyFinished", ({ storyId, status }: { storyId: string; status: string }) => {
  if (current !== storyId) return;
  const error = channel.last("playFunctionThrewException")?.[0];
  Object.assign(window, {
    storyResult: {
      id: storyId,
      status,
      error: error?.message ?? (error ? String(error) : undefined),
      outcome,
      assertions,
    },
  });
});

// Save only the small, fictional values needed to check a result that the final screen cannot show.
export async function checked(assertion: Promise<unknown>, result: Record<string, unknown>) {
  await assertion;
  Object.assign(outcome, structuredClone(result));
}

// A busy runner can take over a second to finish a closing animation.
configure({ asyncUtilTimeout: 5000 });

// Radix replaces an anchored popover's trigger in a mount effect. An update from a layout
// effect makes React run mount effects at once, so play never holds the replaced button.
function MountEffects({ children }: { children: ReactNode }) {
  const [, setMounted] = useState(false);
  useLayoutEffect(() => setMounted(true), []);
  return children;
}

export default definePreview({
  addons: [],
  decorators: [(Story) => createElement(MountEffects, null, createElement(Story))],
  parameters: { layout: "fullscreen", controls: { expanded: true } },
  async beforeEach({ id }) {
    // Navigating to another built story can unload the page before teardown.
    sessionStorage.removeItem("panelTabs");
    current = id;
    assertions.length = 0;
    elements.clear();
    outcome = {};
    setInstalled(localHost, [], ["claude", "codex"]);
    // The runner reloads between stories, so a saved choice outlives their cleanup.
    localStorage.removeItem("tuki.hiddenHosts");
    useDictation.setState({ enabled: true, tidy: true, words: "" });
    useModelSort.setState({ coding: false });
    expect.setState({ assertionCalls: 0 });
    // xterm caches its first measurement, so both fonts must precede mounting.
    const style = getComputedStyle(document.documentElement);
    const [, mono] = await Promise.all([
      document.fonts.load(style.font),
      document.fonts.load("13px " + style.getPropertyValue("--mono"), "Check paths"),
    ]);
    if (!mono.length) throw new Error("The terminal font is unavailable");
  },
  afterEach({ id, viewMode }) {
    if (viewMode === "story" && !expect.getState().assertionCalls) {
      throw new Error(id + " must assert a visible result or action in play.");
    }
  },
});
