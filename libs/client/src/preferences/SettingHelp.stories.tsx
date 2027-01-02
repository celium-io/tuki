import { expect, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { useButtonTooltips } from "../app/useButtonTooltips";
import { SettingHelp } from "./SettingHelp";
import { labFeatures } from "./lab";
import "./preferences.css";

function Warning() {
  useButtonTooltips();
  const feature = labFeatures.find((item) => item.setting === "labScheduledTasks")!;
  return (
    <div className="prefs-field" style={{ padding: "120px 16px" }}>
      <span>
        {feature.title}
        <SettingHelp label={feature.title} text={feature.details} warning />
        <small>{feature.description}</small>
      </span>
    </div>
  );
}

const meta = preview.meta({
  title: "Preferences/Setting help",
  component: Warning,
});

export const WarningOnTouch = meta.story({
  tags: ["phone"],
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Scheduled tasks warning" });
    const body = within(document.body);
    await userEvent.click(button);
    await expect(await body.findByRole("tooltip")).toHaveTextContent("use agent credits");
    await userEvent.keyboard("{Escape}");
    await expect(body.queryByRole("tooltip")).toBeNull();
    await userEvent.click(button);
    await expect(await body.findByRole("tooltip")).toHaveTextContent("Current runs finish");
  },
});
