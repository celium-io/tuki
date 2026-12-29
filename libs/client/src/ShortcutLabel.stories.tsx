import { expect } from "storybook/test";
import preview from "../.storybook/preview";
import { keyLabel, menuKeys } from "./platform/keys";
import { ShortcutLabel } from "./ShortcutLabel";

const labels = {
  Search: menuKeys("Ctrl+K"),
  Files: menuKeys("Ctrl+Shift+E"),
  Terminal: menuKeys("Ctrl+`"),
  "First phrase": keyLabel("Alt+1"),
};
const meta = preview.meta({
  title: "Workspace/Shortcut label",
  component: ShortcutLabel,
  args: { children: labels.Terminal },
  render: () => (
    <dl style={{ width: 220, margin: 24 }}>
      {Object.entries(labels).map(([name, keys]) => (
        <div className="row" key={name} style={{ minHeight: 30 }}>
          <dt>{name}</dt>
          <dd style={{ marginLeft: "auto" }}>
            <ShortcutLabel>{keys}</ShortcutLabel>
          </dd>
        </div>
      ))}
    </dl>
  ),
});
export const ThisKeyboard = meta.story({
  play: async ({ canvas }) => {
    const mac = navigator.platform.includes("Mac");
    const expected = mac
      ? ["⌘K", "⇧⌘E", "⌃`", "⌥1"]
      : ["Ctrl K", "Ctrl Shift E", "Ctrl `", "Alt+1"];
    const shown = canvas.getAllByRole("definition");
    await expect(shown).toHaveLength(expected.length);
    for (const [index, keys] of expected.entries()) {
      await expect(shown[index]).toBeVisible();
      await expect(shown[index]!.textContent).toBe(keys);
    }
    // A larger backtick keeps the Terminal key legible on a Mac.
    const backtick = canvas.queryByText("`");
    if (mac) await expect(backtick).toHaveStyle({ fontSize: "17px" });
    else await expect(backtick).toBeNull();
  },
});
