import { expect, fireEvent, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import type { Thread, UsageRecord } from "../chat/history";
import { Usage } from "./Usage";
import { PreferencesPage } from "./PreferencesPage";
import { useChats } from "../chat/state";
import { UsageChart } from "./UsageChart";
import { aggregate } from "./aggregate";

const now = Date.now();
const threads: Record<string, Thread> = {
  a: {
    id: "a",
    workspace: "D:/projects/trails",
    provider: "claude",
    title: "Test browser permissions",
    draft: "",
    updated: now,
  },
  b: {
    id: "b",
    workspace: "D:/projects/atlas",
    provider: "codex",
    title: "Add a repository picker",
    draft: "",
    updated: now,
  },
};
const records: UsageRecord[] = [7200, 5200, 1800, 6800, 2400, 1900, 3600].map((inputTokens, i) => {
  const thread = threads[i % 2 ? "a" : "b"]!;
  return {
    id: String(i),
    threadId: thread.id,
    provider: thread.provider,
    workspace: thread.workspace,
    time: new Date(now).setDate(new Date(now).getDate() - 6 + i),
    inputTokens,
    thoughtTokens: 110,
    cachedReadTokens: 500,
    cachedWriteTokens: 250,
    outputTokens: 100 * (i + 1),
    used: 38000 + i * 4000,
    size: 128000,
    cost: i === 4 ? undefined : { currency: "USD", amount: inputTokens / 10000 },
  };
});

const meta = preview.meta({
  title: "Preferences/Usage",
  component: Usage,
  parameters: { layout: "fullscreen" },
  args: { records, threads, onThread: fn(), onRefresh: fn(), onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
});

export const Tokens = meta.story({
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    // Each provider reported on alternating days. Keep its curve and readout separate.
    const curves = canvasElement.querySelectorAll(".usage-lines path[stroke]");
    await expect(curves).toHaveLength(2);
    await expect(curves[0]!.getAttribute("d")!.match(/C/g)).toHaveLength(3);
    await expect(curves[1]!.getAttribute("d")!.match(/C/g)).toHaveLength(2);
    await expect(canvasElement.querySelectorAll(".usage-lines linearGradient")).toHaveLength(2);
    const slider = canvas.getByRole("slider");
    slider.focus();
    await fireEvent.change(slider, { target: { value: "1" } });
    await expect(slider).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("Codex No report"),
    );
    const output = canvasElement.querySelector(".usage-cursor output");
    await expect(output).toBeVisible();
    await expect(output).toHaveTextContent(
      "Claude Code " + new Intl.NumberFormat().format(5400).replace(/\s/g, " "),
    );
    const thread = canvas.getByRole("button", { name: "Test browser permissions" });
    await expect(thread).toBeEnabled();
    await expect(getComputedStyle(thread).opacity).toBe("1");
    thread.focus();
    await expect(getComputedStyle(thread).textDecorationLine).toBe("underline");
    await expect(thread.getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
    await userEvent.click(thread);
    await expect(args.onThread).toHaveBeenCalledWith("a");
  },
});
export const UnknownThread = meta.story({
  args: { threads: { a: threads.a! } },
  play: async ({ canvas }) => {
    const missing = canvas.getByRole("button", { name: "Unknown thread" });
    await expect(missing).toBeDisabled();
    await expect(Number(getComputedStyle(missing).opacity)).toBeLessThan(1);
    await expect(getComputedStyle(missing).textDecorationLine).toBe("none");
    await expect(canvas.getByRole("button", { name: "Test browser permissions" })).toBeEnabled();
  },
});
export const NoReports = meta.story({
  args: { records: [] },
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByText("No usage reports yet")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh usage" }));
    await expect(args.onRefresh).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole("button", { name: "Close usage" }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
});
export const Loading = meta.story({
  args: { records: [], loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading usage");
    await expect(canvas.getByRole("main")).toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByRole("button", { name: "Refresh usage" })).toBeDisabled();
    await expect(canvas.queryByText("No usage reports yet")).toBeNull();
  },
});

const usage = fn(async () => records);
function usageHistory() {
  usage.mockClear();
  const previous = window.tuki;
  const state = useChats.getState();
  useChats.setState({ threads });
  Object.assign(window, { tuki: { remote: { usage } } });
  return () => {
    Object.assign(window, { tuki: previous });
    useChats.setState(state, true);
  };
}

export const RefreshFailed = meta.story({
  beforeEach: usageHistory,
  render: () => <PreferencesPage page="usage" onPage={fn()} onClose={fn()} />,
  play: async ({ canvas, userEvent }) => {
    const title = "Test browser permissions";
    await expect(await canvas.findByRole("button", { name: title })).toBeVisible();
    usage.mockRejectedValueOnce(new Error("Offline"));
    const refresh = canvas.getByRole("button", { name: "Refresh usage" });
    await userEvent.click(refresh);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Refresh to try again.");
    await expect(canvas.getByRole("button", { name: title })).toBeVisible();
    await expect(refresh).toBeEnabled();
  },
});

export const RetryLoad = meta.story({
  beforeEach() {
    usage.mockRejectedValueOnce(new Error("Offline"));
    return usageHistory();
  },
  render: () => <PreferencesPage page="usage" onPage={fn()} onClose={fn()} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Couldn’t load the latest usage",
    );
    await expect(canvas.queryByText("No usage reports yet")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh usage" }));
    await expect(
      await canvas.findByRole("button", { name: "Add a repository picker" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(usage).toHaveBeenCalledTimes(2);
  },
});
export const Filtered = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(canvas.getByLabelText("Provider"), "codex");
    await expect(canvas.queryByText("Test browser permissions")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Day" }));
    await expect(canvas.getAllByRole("row")).toHaveLength(5);
    await userEvent.selectOptions(canvas.getByLabelText("Project"), threads.a!.workspace);
    await expect(canvas.getByText("No reports match these filters")).toBeVisible();
  },
});
export const MissingReports = meta.story({
  render: () => (
    <div className="usage" style={{ padding: 24 }}>
      <UsageChart
        bins={[0, 3, undefined, 2, undefined].map((value, index) => ({
          date: new Date(2026, 0, index + 1),
          value: value ?? 0,
          count: value === undefined ? 0 : 1,
        }))}
        providers={[
          {
            id: "codex",
            total: 5,
            values: [0, 3, undefined, 2, undefined],
            threads: new Set(["a"]),
          },
        ]}
        cost={false}
        format={String}
      />
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const slider = canvas.getByRole("slider");
    await fireEvent.change(slider, { target: { value: "0" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringMatching(/0$/));
    await fireEvent.change(slider, { target: { value: "2" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("No report"));
    const curve = canvasElement.querySelector<SVGPathElement>(".usage-lines path[stroke]")!;
    await expect(curve).toHaveAttribute("d", expect.stringMatching(/^M0 100 C[^C]+ 25 0 C[^C]+$/));
    await expect(curve).toBeVisible();
    const end = curve.getPointAtLength(curve.getTotalLength());
    await expect(end.x).toBeCloseTo(75);
    await expect(end.y).toBeCloseTo(100 / 3);
  },
});
export const HourlyChart = meta.story({
  render: () => {
    // A calendar day can be 25 hours. Place reports at the edges of the rolling window.
    const samples = [{ ...records[5]!, time: now - 24 * 3_600_000 }, records[6]!];
    const { bins, providers } = aggregate(samples, "24h", now, "tokens", "");
    return (
      <div className="usage" style={{ padding: 24 }}>
        <UsageChart bins={bins} providers={providers} cost={false} format={String} />
      </div>
    );
  },
  play: async ({ canvas, canvasElement }) => {
    const slider = canvas.getByRole("slider");
    // Each provider has only one report. Never extend it into an unreported hour.
    const marks = canvasElement.querySelectorAll(".usage-single");
    await expect(marks).toHaveLength(2);
    await expect(canvasElement.querySelector(".usage-lines path")).toBeNull();
    for (const mark of marks) {
      await expect(mark).toBeVisible();
      const box = mark.getBoundingClientRect();
      await expect(box.width).toBeGreaterThan(box.height);
    }
    await fireEvent.change(slider, { target: { value: "22" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("No report"));
    await fireEvent.change(slider, { target: { value: "23" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("4300"));
  },
});
export const PartialCosts = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Cost" }));
    await expect(canvas.getByText(/6 of 7 usage reports/)).toBeVisible();
  },
});
export const ContextWindows = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Limits" }));
    const limits = canvas.getAllByRole("progressbar", { name: "Context used" });
    await expect(limits).toHaveLength(2);
    await expect(limits[0]).toHaveAttribute("value", String(62000 / 128000));
    await expect(limits[1]).toHaveAttribute("value", String(58000 / 128000));
  },
});
