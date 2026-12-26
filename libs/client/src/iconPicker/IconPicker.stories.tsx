import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import type { IconColor } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { IconPicker } from "./IconPicker";

const chosen = fn();
function Field() {
  const [icon, setIcon] = useState("bug");
  const [color, setColor] = useState<IconColor>("red");
  return (
    <div style={{ padding: 24, height: 480 }}>
      <IconPicker
        icon={icon}
        color={color}
        onIcon={(name) => {
          chosen(name);
          setIcon(name);
        }}
        onColor={setColor}
      />
    </div>
  );
}
const meta = preview.meta({
  title: "Workspace/Icon picker",
  component: IconPicker,
  args: { icon: "bug", color: "red", onIcon: fn(), onColor: fn() },
  render: () => <Field />,
  beforeEach() {
    chosen.mockClear();
    const key = "tuki.recentIcons";
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify(["rocket", "star"]));
    return () => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    };
  },
});
const open = async (click: (element: Element) => Promise<void>, name = "Icon: Bug") => {
  await click(within(document.body).getByRole("button", { name }));
  const picker = within(
    await within(document.body).findByRole("dialog", { name: "Choose an icon" }),
  );
  await waitFor(() => expect(picker.queryByText("Loading more icons…")).toBeNull(), {
    timeout: 10_000,
  });
  return picker;
};

export const Browse = meta.story({
  play: async ({ userEvent }) => {
    const picker = await open(userEvent.click);
    await expect(picker.getByRole("combobox")).toHaveFocus();
    await expect(picker.getByText("Recent")).toBeVisible();
    await expect(picker.getByText("Suggested")).toBeVisible();
    await expect(picker.getAllByRole("gridcell", { name: "Bug" })[0]).toHaveAttribute(
      "aria-current",
      "true",
    );
    // The full set stays out of the page until it scrolls into view.
    const rows = Number(picker.getByRole("grid").getAttribute("aria-rowcount"));
    await expect(rows).toBeGreaterThan(300);
    await expect(picker.getAllByRole("row").length).toBeLessThan(20);
  },
});

export const FindByMeaning = meta.story({
  play: async ({ userEvent }) => {
    const picker = await open(userEvent.click);
    await userEvent.click(picker.getByRole("radio", { name: "Green" }));
    const recent = picker.getAllByRole("gridcell", { name: "Rocket" })[0]!;
    await userEvent.type(picker.getByRole("combobox"), "money");
    await expect(await picker.findByRole("gridcell", { name: "Banknote" })).toBeVisible();
    // An in-progress click on the previous icon must never select its replacement.
    await expect(recent).not.toBeInTheDocument();
    await expect(picker.getByRole("status")).toHaveTextContent(/^\d+ icons$/);
    await expect(picker.getByRole("radio", { name: "Green" })).toBeChecked();
    await expect(chosen).not.toHaveBeenCalled();
  },
});

export const Keyboard = meta.story({
  play: async ({ userEvent }) => {
    const picker = await open(userEvent.click);
    const search = picker.getByRole("combobox");
    const active = () =>
      document.getElementById(search.getAttribute("aria-activedescendant") ?? "")?.ariaLabel;
    await userEvent.keyboard("{ArrowDown}");
    await expect(active()).toBe("Rocket");
    await userEvent.keyboard("{ArrowRight}");
    await expect(active()).toBe("Star");
    await userEvent.keyboard("{ArrowDown}");
    await expect(active()).toBe("Circle question mark");
    // Typing returns to the search field, where Enter picks the closest match.
    await userEvent.keyboard("history");
    await waitFor(() => expect(active()).toBe("Rotate ccw clock"));
    await userEvent.keyboard("{Enter}");
    await expect(chosen).toHaveBeenCalledExactlyOnceWith("rotate-ccw-clock");
    const trigger = within(document.body).getByRole("button", { name: "Icon: Rotate ccw clock" });
    await expect(trigger).toHaveFocus();
    // The latest choice comes first the next time.
    const again = await open(userEvent.click, "Icon: Rotate ccw clock");
    await userEvent.keyboard("{ArrowDown}");
    await expect(again.getAllByRole("gridcell", { selected: true })[0]).toHaveAccessibleName(
      "Rotate ccw clock",
    );
  },
});

export const NoMatches = meta.story({
  play: async ({ userEvent }) => {
    const picker = await open(userEvent.click);
    await userEvent.type(picker.getByRole("combobox"), "zzzz");
    await expect(picker.getByRole("status")).toHaveTextContent("No icons match. Try another word.");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(chosen).not.toHaveBeenCalled();
  },
});
