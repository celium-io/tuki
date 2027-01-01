import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { Settings } from "./Settings";
import { ProjectSettings } from "./ProjectSettings";
import { Backups } from "./Backups";
import { usePreferences } from "./store";
import { useChats } from "../chat/state";
import { setInstalled, useAgents } from "../agents/agents";
import { alertKey, previewKey } from "../transport/notifications";
import { useAppearance } from "./appearance";
import { schema } from "../platform/preferences";
import { localCapabilities, type Platform } from "../platform/platform";
import "./preferences.css";
import { localHost } from "../host/host";

const meta = preview.meta({
  title: "Preferences/Settings",
  component: Settings,
  parameters: { layout: "fullscreen" },
  args: { projects: ["D:/projects/trails", "D:/projects/atlas"] },
  beforeEach() {
    const previous = localStorage.getItem(alertKey);
    const preview = localStorage.getItem(previewKey);
    const options = localStorage.getItem("tuki.notificationOptions");
    localStorage.removeItem("tuki.notificationOptions");
    localStorage.removeItem(previewKey);
    const preferences = usePreferences.getState();
    localStorage.removeItem(alertKey);
    usePreferences.setState(schema.parse({}));
    return () => {
      if (previous === null) localStorage.removeItem(alertKey);
      else localStorage.setItem(alertKey, previous);
      if (preview === null) localStorage.removeItem(previewKey);
      else localStorage.setItem(previewKey, preview);
      if (options === null) localStorage.removeItem("tuki.notificationOptions");
      else localStorage.setItem("tuki.notificationOptions", options);
      usePreferences.setState(preferences);
    };
  },
  decorators: [
    function Device(Story) {
      useAppearance();
      return (
        <div className="prefs" style={{ display: "block", height: "100vh", overflow: "auto" }}>
          <div className="prefs-body">
            <h1>Settings</h1>
            <Story />
          </div>
        </div>
      );
    },
  ],
});

function permission(result: "pending" | "granted" | "denied" | "error") {
  return () => {
    const request = spyOn(Notification, "requestPermission");
    if (result === "pending") request.mockImplementation(() => new Promise(() => {}));
    else if (result === "error") {
      localStorage.setItem(alertKey, "attention");
      request.mockRejectedValue(new Error("Notification service unavailable"));
    } else request.mockResolvedValue(result);
    return () => request.mockRestore();
  };
}

export const NotificationsPending = meta.story({
  beforeEach: permission("pending"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Needs attention" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("button", { name: "Off", pressed: true })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Needs attention" })).toBeDisabled();
    await expect(
      canvas.getByRole("button", { name: "Attention and finished turns" }),
    ).toBeDisabled();
    await expect(localStorage.getItem(alertKey)).toBeNull();
  },
});

export const NotificationsDenied = meta.story({
  beforeEach: permission("denied"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Needs attention" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Allow notifications in your browser to receive alerts.",
    );
    await expect(canvas.getByRole("button", { name: "Off", pressed: true })).toBeEnabled();
    await expect(localStorage.getItem(alertKey)).toBe("off");
  },
});

export const NotificationsError = meta.story({
  beforeEach: permission("error"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Attention and finished turns" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not enable notifications here. Check your system settings.",
    );
    await expect(
      canvas.getByRole("button", { name: "Needs attention", pressed: true }),
    ).toBeEnabled();
    await expect(localStorage.getItem(alertKey)).toBe("attention");
  },
});

export const NotificationsEnabled = meta.story({
  beforeEach: permission("granted"),
  play: async ({ canvas, userEvent }) => {
    const all = canvas.getByRole("button", { name: "Attention and finished turns" });
    await userEvent.click(all);
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await expect(localStorage.getItem(alertKey)).toBe("all");
    // A second tab turns notifications off before its storage event arrives.
    localStorage.setItem(alertKey, "off");
    await userEvent.click(canvas.getByRole("switch", { name: "Sound" }));
    await expect(localStorage.getItem(alertKey)).toBe("off");
    await expect(canvas.getByRole("alert")).toHaveTextContent("Notifications changed");
    await userEvent.click(all);
    await expect(all).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Approvals", "Questions", "Finished turns", "Failures", "Sound"]) {
      await expect(canvas.getByRole("switch", { name })).toBeChecked();
    }
    const sides = canvas.getByRole("switch", { name: "Include side chats" });
    await expect(sides).not.toBeChecked();
    await userEvent.click(sides);
    await expect(JSON.parse(localStorage.getItem("tuki.notificationOptions")!).sideChats).toBe(
      true,
    );
    await userEvent.click(sides);
    await expect(canvas.getByRole("button", { name: "Status only", pressed: true })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Private", pressed: true })).toBeVisible();
    await expect(canvas.getByText(/Names may appear on the lock screen/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Project name" }));
    await expect(localStorage.getItem(previewKey)).toBe("project");
    await userEvent.click(canvas.getByRole("button", { name: "Project and title" }));
    await expect(localStorage.getItem(previewKey)).toBe("thread");
    await userEvent.click(canvas.getByRole("button", { name: "Private" }));
    await expect(localStorage.getItem(previewKey)).toBe("private");
    await userEvent.tab({ shift: true });
    await expect(all).toHaveFocus();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const NotificationsUnavailable = meta.story({
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        notifications: { supported: fn(async () => false) },
      },
    });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  play: async ({ canvas }) => {
    await expect(window.tuki.notifications!.supported).toHaveBeenCalled();
    await expect(canvas.getByText("Notifications are unavailable here.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Needs attention" })).toBeDisabled();
  },
});

export const SearchSettings = meta.story({
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByRole("searchbox", { name: "Search settings" });
    await userEvent.type(input, "zzzz");
    await expect(canvas.getByText("No matching settings")).toBeVisible();
    await userEvent.clear(input);
    await userEvent.type(input, "Tuki");
    await expect(canvas.getByText("Tuki", { selector: "label" })).toBeVisible();
    await userEvent.clear(input);
    await userEvent.type(input, "Ctrl + Enter");
    await expect(canvas.getByRole("heading", { name: "Composer" })).toBeVisible();
    await userEvent.clear(input);
    await userEvent.type(input, "Suggest next prompt");
    await expect(canvas.getByRole("combobox", { name: /Suggest next prompt/ })).toBeVisible();
    await userEvent.clear(input);
    await userEvent.type(input, "Font size");
    await expect(canvas.getByRole("slider")).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Lab" })).toBeNull();
    await expect(canvas.getByText("No matching settings")).not.toBeVisible();
  },
});
export const DeviceDefaults = meta.story({
  beforeEach() {
    // Older profiles have no project metadata. Invalid styles cannot reach the page.
    usePreferences.setState(
      schema.parse({
        theme: "invalid",
        customThemes: { invalid: { appearance: "light", colors: { accent: "url(unsafe)" } } },
        fontSize: 18,
      }),
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: "On this device" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Off" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(canvas.getAllByRole("radio")).toHaveLength(3);
    await expect(canvas.getByRole("radio", { name: "Tuki" })).toBeChecked();
    await expect(document.documentElement).toHaveAttribute("data-theme", "tuki");
    await expect(canvas.getByRole("slider")).toHaveValue("18");
    await expect(canvas.getAllByRole("switch", { checked: false })).toHaveLength(7);
    await expect(canvas.getByRole("switch", { name: "Apps" })).not.toBeChecked();
    await expect(canvas.getByText(/Open Settings in the Tuki desktop app/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Export backup" })).toBeNull();
    await expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
  },
});

export const Lab = meta.story({
  play: async ({ canvas, userEvent }) => {
    const lab = canvas.getByRole("region", { name: "Lab" });
    await expect(lab).toHaveAccessibleDescription(/experimental.*edit files.*agent credits/);
    await expect(lab).toHaveAccessibleDescription(/everyone on this server/);
    await expect(lab).toHaveAccessibleDescription(/Resume each task or trigger individually/);
    const workflows = canvas.getByRole("switch", { name: "Workflows" });
    const tasks = canvas.getByRole("switch", { name: "Scheduled tasks" });
    const contexts = canvas.getByRole("switch", { name: "Contexts" });
    const profiler = canvas.getByRole("switch", { name: "Thread profiler" });
    await expect(workflows).toHaveAccessibleDescription(/Finish or cancel active runs/);
    await expect(contexts).toHaveAccessibleDescription(/Saved instructions still apply/);
    await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
    await expect(profiler).not.toBeChecked();
    await userEvent.click(profiler);
    await expect(profiler).toBeChecked();
    await userEvent.click(tasks);
    await expect(tasks).toBeChecked();
    await expect(workflows).not.toBeChecked();
    await expect(contexts).not.toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(tasks).toBeChecked();
    await expect(profiler).toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await userEvent.click(canvas.getByRole("button", { name: "Reset settings" }));
    await expect(tasks).not.toBeChecked();
    await expect(profiler).not.toBeChecked();
    workflows.focus();
    await userEvent.keyboard(" ");
    await expect(workflows).toBeChecked();
    await userEvent.tab();
    await expect(tasks).toHaveFocus();
    lab.scrollIntoView({ block: "center" });
  },
});

export const ThreadProfiler = meta.story({
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, {
      tuki: { capabilities: localCapabilities, remote: { request: fn(async () => {}) } },
    });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  play: async ({ canvas, userEvent }) => {
    const profiler = canvas.getByRole("switch", { name: "Thread profiler" });
    await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
    await userEvent.click(profiler);
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: { labThreadProfiler: true },
    });
    // The host acknowledgement alone does not change the shared switch.
    await expect(profiler).not.toBeChecked();
    usePreferences.setState({ labThreadProfiler: true });
    await expect(
      await canvas.findByRole("switch", { name: "Thread profiler", checked: true }),
    ).toBeChecked();
    canvas.getByRole("region", { name: "Lab" }).scrollIntoView({ block: "center" });
  },
});

const atlas = "D:/projects/atlas";
const launch = { projectTitles: { [atlas]: "Launch map" }, projectIcons: { [atlas]: "🚀" } };

function projectDisplay(state: "new" | "custom" | "pending" | "rejected" | "offline" | "empty") {
  return () => {
    const previous = window.tuki;
    const chats = useChats.getState();
    const request = fn(async () => {
      if (state === "pending") return new Promise<void>(() => {});
      if (state === "rejected") throw new Error("This project is no longer available.");
    });
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    useChats.setState({
      disconnected: state === "offline",
      projectFolders:
        state === "empty"
          ? []
          : [
              {
                id: "paths",
                root: "D:/projects/trails",
                name: "Trails",
                kind: "external",
                primary: true,
              },
              { id: "maps", root: atlas, name: "Atlas", kind: "managed", primary: true },
              {
                id: "maps",
                root: "D:/projects/atlas-notes",
                name: "Atlas",
                kind: "linked",
                primary: false,
              },
              {
                id: null,
                root: "D:/scratch/notes",
                name: "No Project",
                kind: "scratch",
                primary: false,
              },
            ],
    });
    if (state === "custom") usePreferences.setState(launch);
    if (state === "offline") usePreferences.setState({ projectIcons: { [atlas]: "ME" } });
    return () => {
      useChats.setState(chats, true);
      Object.assign(window, { tuki: previous });
    };
  };
}

export const ProjectDisplaySaved = meta.story({
  beforeEach() {
    const restore = projectDisplay("new")();
    const root = "\\\\?\\UNC\\wsl.localhost\\Example\\home\\demo\\garden";
    useChats.setState({
      projectFolders: useChats
        .getState()
        .projectFolders?.map((p) => (p.id === "paths" ? { ...p, root } : p)),
    });
    usePreferences.setState({ projectTitles: { [root]: "Garden plan" } });
    return restore;
  },
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);
    await expect(form.getAllByRole("option")).toHaveLength(2);
    const label = "\\\\wsl.localhost\\Example\\home\\demo\\garden";
    await expect(form.getByRole("combobox", { name: "Project" })).toHaveAttribute("title", label);
    await expect(form.getByRole("option", { name: /Garden plan/ })).toHaveTextContent(
      "Garden plan — " + label,
    );
    await expect(form.getByRole("textbox", { name: "Display name" })).toHaveValue("Garden plan");
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Project" }), "maps");
    const name = form.getByRole("textbox", { name: "Display name" });
    const save = form.getByRole("button", { name: "Save changes" });
    await expect(save).toBeDisabled();
    await expect(getComputedStyle(save).opacity).toBe("1");
    await userEvent.type(name, "יומן טיסה 42");
    await expect(name).toHaveStyle({ direction: "rtl" });
    await userEvent.clear(name);
    await userEvent.type(name, "Launch map");
    await expect(name).toHaveStyle({ direction: "ltr" });
    await userEvent.click(form.getByRole("radio", { name: "Rocket" }));
    await userEvent.click(save);
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: "Launch map",
      icon: "🚀",
    });
    // The new-thread defaults read the confirmed preferences, independently of the editor.
    const defaults = within(canvas.getByLabelText(/Apply to/));
    await expect(defaults.getByRole("option", { name: /^Atlas/ })).toHaveValue(atlas);
    usePreferences.setState(launch);
    await expect(await defaults.findByRole("option", { name: /^🚀 Launch map/ })).toHaveValue(
      atlas,
    );
    await expect(form.getByRole("combobox", { name: "Project" })).toHaveValue("maps");
    await expect(form.getByRole("radio", { name: "Rocket" })).toBeChecked();
    await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
    region.scrollIntoView({ block: "center" });
  },
});

export const ProjectDisplayCleared = meta.story({
  beforeEach: projectDisplay("custom"),
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Project" }), "maps");
    const name = form.getByRole("textbox", { name: "Display name" });
    await expect(name).toHaveValue("Launch map");
    await expect(form.getByRole("radio", { name: "Rocket" })).toBeChecked();
    await userEvent.clear(name);
    await userEvent.click(form.getByRole("radio", { name: "Default folder" }));
    await userEvent.click(form.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: null,
      icon: null,
    });
    usePreferences.setState({ projectTitles: {}, projectIcons: {} });
    const defaults = within(canvas.getByLabelText(/Apply to/));
    await expect(await defaults.findByRole("option", { name: /^Atlas/ })).toHaveValue(atlas);
    await expect(form.getByRole("textbox", { name: "Display name" })).toHaveValue("");
    await expect(form.getByRole("radio", { name: "Default folder" })).toBeChecked();
    region.scrollIntoView({ block: "center" });
  },
});

export const ProjectDisplayPending = meta.story({
  beforeEach: projectDisplay("pending"),
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Project" }), "paths");
    await userEvent.click(form.getByRole("radio", { name: "Rocket" }));
    await userEvent.click(form.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "paths",
      icon: "🚀",
    });
    await expect(form.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(form.getByRole("textbox", { name: "Display name" })).toBeDisabled();
    region.scrollIntoView({ block: "center" });
  },
});

export const ProjectDisplayRejected = meta.story({
  tags: ["phone"],
  beforeEach: projectDisplay("rejected"),
  render: () => <ProjectSettings />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Project" }), "maps");
    const name = canvas.getByRole("textbox", { name: "Display name" });
    await userEvent.type(name, "Temporary");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Discard changes" }),
    );
    await expect(name).toHaveValue("");
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
    await userEvent.type(name, "Field maps");
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: "Field maps",
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "This project is no longer available.",
    );
    await expect(name).toHaveValue("Field maps");
    await expect(canvas.getByRole("button", { name: "Save changes" })).toBeEnabled();
  },
});

export const ProjectDisplayOffline = meta.story({
  beforeEach: projectDisplay("offline"),
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Project" }), "maps");
    await expect(form.getByRole("radio", { name: "Saved icon ME" })).toBeChecked();
    await userEvent.type(form.getByRole("textbox", { name: "Display name" }), "Local edit");
    await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(form.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
    region.scrollIntoView({ block: "center" });
  },
});

export const ProjectDisplayEmpty = meta.story({
  args: { projects: [] },
  beforeEach: projectDisplay("empty"),
  play: async ({ canvas }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    await expect(
      within(region).getByText("Open a project to customize its name and icon."),
    ).toBeVisible();
    await expect(within(region).queryByRole("combobox")).toBeNull();
    region.scrollIntoView({ block: "center" });
  },
});

export const SavedPalette = meta.story({
  beforeEach() {
    usePreferences.setState(
      schema.parse({
        theme: "lagoon",
        customThemes: {
          lagoon: {
            appearance: "light",
            colors: { accent: "#067787", background: "#f3fcfe", foreground: "#033746" },
          },
        },
        projectTitles: { "D:/projects/atlas": "Map editor" },
        projectIcons: { "D:/projects/atlas": "ME" },
      }),
    );
  },
  play: async ({ canvas, userEvent }) => {
    const root = document.documentElement;
    const saved = canvas.getByRole("radio", { name: "lagoon" });
    const search = canvas.getByRole("searchbox", { name: "Search settings" });
    await userEvent.type(search, "LAGOON");
    await expect(canvas.getByText("lagoon", { selector: "label" })).toBeVisible();
    await userEvent.clear(search);
    await expect(saved).toBeChecked();
    await expect(root).toHaveAttribute("data-appearance", "light");
    await expect(root.style.getPropertyValue("--accent")).toBe("#067787");
    await expect(canvas.getByRole("option", { name: /ME Map editor/ })).toHaveValue(
      "D:/projects/atlas",
    );
    await userEvent.click(canvas.getByRole("radio", { name: "Tuki" }));
    await expect(root).toHaveAttribute("data-theme", "tuki");
    await expect(root.style.getPropertyValue("--accent")).toBe("");
    await expect(root).not.toHaveAttribute("data-appearance");
    const { update } = usePreferences.getState();
    usePreferences.setState({
      update: (_, reject) => reject?.(new Error("Increase contrast for accent on background.")),
    });
    await userEvent.click(saved);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("accent on background");
    await expect(saved).not.toBeChecked();
    usePreferences.setState({ update });
    await userEvent.click(saved);
    await expect(root.style.getPropertyValue("--bg")).toBe("#f3fcfe");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});
export const UnavailableDefault = meta.story({
  beforeEach() {
    const agents = useAgents.getState();
    setInstalled(localHost, [], ["codex"]);
    usePreferences.setState({ provider: "claude" });
    return () => useAgents.setState(agents, true);
  },
  play: async ({ canvas, userEvent }) => {
    const control = canvas.getByLabelText(/Default provider/);
    await expect(control).toHaveDisplayValue("Claude Code (unavailable)");
    await expect(canvas.getByRole("option", { name: "Claude Code (unavailable)" })).toBeDisabled();
    await userEvent.selectOptions(control, "codex");
    await expect(usePreferences.getState().provider).toBe("codex");
    await expect(control).toHaveDisplayValue("Codex");
    await expect(canvas.queryByRole("option", { name: /unavailable/ })).toBeNull();
  },
});

export const ProjectOverride = meta.story({
  play: async ({ canvas, userEvent }) => {
    const recovery = canvas.getByRole("checkbox", {
      name: /Automatically resume interrupted threads/,
    });
    await expect(recovery).toBeChecked();
    await userEvent.click(recovery);
    await expect(recovery).not.toBeChecked();
    await userEvent.selectOptions(canvas.getByLabelText(/Apply to/), "D:/projects/atlas");
    await userEvent.selectOptions(canvas.getByLabelText(/Default provider/), "codex");
    await expect(canvas.getByLabelText(/Default provider/)).toHaveValue("codex");
  },
});

export const NoAgents = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    setInstalled(localHost, [], []);
    return () => useAgents.setState(previous, true);
  },
  play: async ({ canvas }) => {
    const provider = canvas.getByLabelText(/Default provider/);
    await expect(provider).toBeDisabled();
    await expect(provider).toHaveDisplayValue("No agents enabled");
    provider.scrollIntoView({ block: "center" });
  },
});

function rejectChange() {
  const previous = window.tuki;
  const request = fn(async () => {
    throw new Error("Finish active runs before changing these settings.");
  });
  Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
  usePreferences.setState({ labWorkflows: true });
  return () => {
    Object.assign(window, { tuki: previous });
  };
}

export const LabChangeRejected = meta.story({
  beforeEach: rejectChange,
  play: async ({ canvas, userEvent }) => {
    const workflows = canvas.getByRole("switch", { name: "Workflows" });
    await userEvent.click(workflows);
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: { labWorkflows: false },
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Finish active runs");
    await expect(workflows).toBeChecked();
    workflows.scrollIntoView({ block: "center" });
  },
});

export const ResetConfirmation = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await expect(
      canvas.getByText(/Reset shared settings and project provider overrides/),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    const reset = canvas.getByRole("button", { name: "Reset settings" });
    await expect(reset).toBeEnabled();
    reset.scrollIntoView({ block: "center" });
  },
});

export const ResetRejected = meta.story({
  beforeEach: rejectChange,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await userEvent.click(canvas.getByRole("button", { name: "Reset settings" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "resetPreferences",
    });
    const error = await canvas.findByRole("alert");
    await expect(error).toHaveTextContent("Finish active runs");
    await expect(canvas.getByRole("switch", { name: "Workflows" })).toBeChecked();
    await expect(canvas.getByRole("button", { name: "Restore defaults" })).toBeEnabled();
    error.scrollIntoView({ block: "center" });
  },
});

const backups: NonNullable<Platform["backups"]> = {
  daily: async (enabled = false) => ({ enabled, directory: "Local copies" }),
  export: async () => "saved.tuki",
  review: async () => ({
    id: "reviewed",
    name: "saved.tuki",
    created: 1800000000000,
    threads: 4,
    projects: ["D:/projects/atlas"],
    entries: 16,
    queued: 2,
    schedules: 1,
  }),
  restore: async (id) => {
    if (id !== "reviewed") throw new Error("Wrong review");
    return "Restored copy";
  },
  restored: async () => undefined,
  open: async (profile) => {
    if (profile !== "Restored copy") throw new Error("Wrong profile");
  },
};

export const BackupConfirmation = meta.story({
  render: () => <Backups api={backups} />,
  play: async ({ canvas, userEvent }) => {
    const review = canvas.getByRole("button", { name: "Review backup" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await expect(await canvas.findByText("saved.tuki")).toBeVisible();
    await expect(canvas.getByText(/Queues and schedules stay paused/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Restore to new profile" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const BackupPending = meta.story({
  render: () => <Backups api={{ ...backups, export: () => new Promise(() => {}) }} />,
  play: async ({ canvas, userEvent }) => {
    const save = canvas.getByRole("button", { name: "Export backup" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await expect(await canvas.findByRole("status")).toHaveTextContent("Saving backup");
    await expect(save).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Review backup" })).toBeDisabled();
    await expect(canvas.getByRole("checkbox", { name: /Daily local backup/ })).toBeDisabled();
  },
});

export const BackupFailed = meta.story({
  render: () => (
    <Backups
      api={{
        ...backups,
        review: async () => {
          throw new Error("This backup is incomplete.");
        },
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const review = canvas.getByRole("button", { name: "Review backup" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This backup is incomplete.");
    await expect(review).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Restore to new profile" })).toBeNull();
  },
});

export const BackupReview = meta.story({
  render: () => <Backups api={backups} />,
  play: async ({ canvas, userEvent }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    const daily = canvas.getByRole("checkbox", { name: /Daily local backup/ });
    await waitFor(() => expect(daily).toBeEnabled());
    await expect(daily).not.toBeChecked();
    await userEvent.click(daily);
    await waitFor(() => expect(daily).toBeChecked());
    await userEvent.click(button("Export backup"));
    await expect(await canvas.findByText("Backup saved to saved.tuki")).toBeVisible();
    await userEvent.click(button("Review backup"));
    for (const count of ["4 threads", "16 entries", "2 queued", "1 scheduled"]) {
      await expect(await canvas.findByText(count)).toBeVisible();
    }
    await userEvent.click(canvas.getByText("Project paths (1)"));
    await expect(canvas.getByText("D:/projects/atlas")).toBeVisible();
    await userEvent.click(button("Cancel"));
    await expect(canvas.queryByText("Restore to new profile")).toBeNull();
    await expect(canvas.queryByText("Open restored profile")).toBeNull();
    await userEvent.click(button("Review backup"));
    await userEvent.click(await canvas.findByRole("button", { name: "Restore to new profile" }));
    await expect(await canvas.findByText("Restored copy")).toBeVisible();
    await userEvent.click(button("Open restored profile"));
    await expect(await canvas.findByText(/Started a separate Tuki window/)).toBeVisible();
  },
});
