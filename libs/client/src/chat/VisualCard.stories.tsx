import { expect, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import { VisualCard } from "./Message";
import { localCapabilities } from "../platform/platform";

// Storybook runs outside Electron. The fixture supplies its own sandbox URL.
const html = `<!doctype html>
<meta charset="utf-8">
<style>
  body{font:16px/1.6 system-ui;padding:24px;background:#f6f7fb;color:#151624}
  input,progress{width:100%;accent-color:#c32d57}
</style>
<h2>Completed checks</h2>
<input aria-label="Checks" type="range" min="0" max="32" value="24" oninput="count.textContent=this.value;bar.value=this.value">
<p><strong id="count">24</strong> of 32 passing</p>
<progress value="24" max="32" id="bar"></progress>`;
const meta = preview.meta({
  title: "Chat/HTML visual",
  component: VisualCard,
  decorators: [
    (Story) => (
      <div className="transcript">
        <Story />
      </div>
    ),
  ],
  args: {
    html,
    title: "Test progress",
    url: "data:text/html;charset=utf-8," + encodeURIComponent(html),
    onOpen: fn(),
  },
});
export const Interactive = meta.story({
  play: async ({ canvas, args, userEvent }) => {
    const frame = canvas.getByTitle("Test progress");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).toHaveAttribute("src", args.url);
    await userEvent.click(canvas.getByRole("button", { name: "Open in browser panel" }));
    await expect(args.onOpen).toHaveBeenCalledOnce();
  },
});
export const Source = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "View source" }));
    await expect(canvas.getByText(/<!doctype html>/)).toBeVisible();
  },
});

export const LinkConfirmation = meta.story({
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, { tuki: { capabilities: localCapabilities } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  play: async ({ canvas, userEvent }) => {
    const frame = canvas.getByTitle<HTMLIFrameElement>("Test progress");
    const url = "https://example.org/checks";
    const show = () =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          origin: "null",
          data: { type: "visualLink", url },
        }),
      );
    frame.focus();
    show();
    await userEvent.click(await canvas.findByRole("button", { name: "Dismiss link" }));
    await expect(canvas.queryByRole("link", { name: url })).toBeNull();
    frame.focus();
    show();
    const link = await canvas.findByRole("link", { name: url });
    await expect(link).toHaveAttribute("href", url);
    frame.blur();
    await expect(frame).not.toHaveFocus();
    await expect(link).toBeVisible();
  },
});
