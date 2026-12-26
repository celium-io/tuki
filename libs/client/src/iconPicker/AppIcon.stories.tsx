import { expect, waitFor } from "storybook/test";
import type { IconColor } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { AppIcon } from "./AppIcon";

const colors: IconColor[] = [
  "default",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
];
const meta = preview.meta({
  title: "Workspace/App icon",
  component: AppIcon,
  args: { name: "bug" },
});

export const Colors = meta.story({
  render: () => (
    <div className="row" style={{ gap: 12, padding: 24 }}>
      {colors.map((color) => (
        <AppIcon key={color} name="bug" color={color} />
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const icons = [...canvasElement.querySelectorAll("svg")];
    await expect(new Set(icons.map((icon) => getComputedStyle(icon).color)).size).toBe(
      colors.length,
    );
    await expect(icons[0]!).toBeVisible();
  },
});

export const LoadedOnDemand = meta.story({
  render: () => (
    <div className="row" style={{ gap: 12, padding: 24 }}>
      <AppIcon name="banknote" color="green" />
      {/* A newer version of Tuki can save a name that this one does not have. */}
      <AppIcon name="not-an-icon" color="red" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector(".lucide-banknote")).toBeInTheDocument(),
      { timeout: 10_000 },
    );
    await expect(canvasElement.querySelector(".lucide-banknote")).toBeVisible();
    await expect(canvasElement.querySelector(".lucide-message-square")).toBeVisible();
  },
});
