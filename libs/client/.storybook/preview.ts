import { definePreview } from "@storybook/react-vite";
import { createElement, useLayoutEffect, useState, type ReactNode } from "react";
import { configure, expect } from "storybook/test";
import { setInstalled } from "../src/agents/agents";
import { useModelSort } from "../src/chat/codingScores";
import { useDictation } from "../src/chat/dictation";
import "../src/style.css";
import { localHost } from "../src/host/host";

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
  async beforeEach() {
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
