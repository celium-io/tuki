import { expect, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import { PagePicker } from "./PagePicker";
import "./browser.css";

const meta = preview.meta({
  title: "Workspace/Page picker",
  component: PagePicker,
  args: { onClose: fn(), onError: fn() },
  decorators: [
    (Story) => (
      <div className="tuki-browser" style={{ width: "min(440px,100vw)", height: 350 }}>
        <div className="bp-stage">
          <Story />
        </div>
      </div>
    ),
  ],
});

export const Options = meta.story({
  args: {
    event: {
      type: "picker",
      tab: "garden",
      picker: "season",
      control: {
        kind: "select",
        selected: 0,
        options: [
          { label: "Spring", disabled: false },
          { label: "Summer", disabled: false },
          { label: "Autumn", disabled: true },
        ],
      },
    },
  },
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("listbox");
    await userEvent.selectOptions(field, "1");
    await expect(field).toHaveValue("1");
    await expect(canvas.getByRole("option", { name: "Autumn" })).toBeDisabled();
  },
});
export const DateField = meta.story({
  tags: ["phone"],
  args: {
    event: {
      type: "picker",
      tab: "garden",
      picker: "day",
      control: {
        kind: "date",
        value: "2030-05-04",
        min: "2030-01-01",
        max: "2031-01-01",
        step: "1",
      },
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText("Page value")).toHaveValue("2030-05-04");
    await expect(canvas.getByRole("button", { name: "Apply" })).toBeEnabled();
  },
});
export const ColorField = meta.story({
  args: {
    event: {
      type: "picker",
      tab: "garden",
      picker: "paint",
      control: { kind: "color", value: "#225599" },
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText("Page value")).toHaveValue("#225599");
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});
