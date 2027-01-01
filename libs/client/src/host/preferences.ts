import { createStore } from "zustand/vanilla";
import type { PreferencePatch } from "@tuki/protocol";
import type { Platform } from "../platform/platform";
import { schema, type Preferences } from "../platform/preferences.ts";

type Setting = Exclude<keyof PreferencePatch, "homeLayout" | "expectedHomeLayout">;

export type PreferenceState = Preferences & {
  update: (changes: Partial<Pick<Preferences, Setting>>, onError?: (error: Error) => void) => void;
  setProjectProvider: (root: string, provider: string | null, model?: string) => void;
  reset: (onError?: (error: Error) => void) => void;
};

export function createPreferences(
  platform: () => Platform | undefined,
  report: (error: unknown) => void,
) {
  return createStore<PreferenceState>((set) => ({
    ...schema.parse({}),
    update(changes, onError = report) {
      // Connected viewers follow the authoritative patch, including coalesced
      // changes. Standalone components have no host to send a patch.
      const remote = platform()?.remote;
      if (!remote)
        return set(
          changes.provider ? { ...changes, defaultModel: changes.defaultModel ?? "" } : changes,
        );
      void remote.request({ type: "preferences", changes }).catch(onError);
    },
    setProjectProvider(root, provider, model) {
      const remote = platform()?.remote;
      if (!remote) {
        return set((s) => {
          const overrides = { ...s.overrides };
          if (provider) overrides[root] = provider;
          else delete overrides[root];
          const modelOverrides = { ...s.modelOverrides };
          if (provider && model) modelOverrides[root] = model;
          else delete modelOverrides[root];
          return { overrides, modelOverrides };
        });
      }
      void remote
        .request(
          provider
            ? { type: "setProjectProvider", root, provider, model }
            : { type: "clearProjectProvider", root },
        )
        .catch(report);
    },
    reset(onError = report) {
      const remote = platform()?.remote;
      if (!remote) {
        const {
          theme,
          fontSize,
          autoResume,
          settleIdleDays,
          settleClosedPulls,
          labWorkflows,
          labScheduledTasks,
          labApps,
          labContexts,
          labThreadProfiler,
          labPinnedPhrases,
          labHome,
          homeLayout,
          openLinksExternally,
          sendKey,
          steerWhileBusy,
          promptSuggestions,
          gitSuggestions,
          provider,
          overrides,
          defaultModel,
          threadDefaults,
          modelOverrides,
          defaultBrowserAccess,
          defaultWorkspaceTools,
          agentMessages,
        } = schema.parse({});
        return set({
          theme,
          fontSize,
          autoResume,
          settleIdleDays,
          settleClosedPulls,
          labWorkflows,
          labScheduledTasks,
          labApps,
          labContexts,
          labThreadProfiler,
          labPinnedPhrases,
          labHome,
          homeLayout,
          openLinksExternally,
          sendKey,
          steerWhileBusy,
          promptSuggestions,
          gitSuggestions,
          provider,
          overrides,
          defaultModel,
          threadDefaults,
          modelOverrides,
          defaultBrowserAccess,
          defaultWorkspaceTools,
          agentMessages,
        });
      }
      void remote.request({ type: "resetPreferences" }).catch(onError);
    },
  }));
}
