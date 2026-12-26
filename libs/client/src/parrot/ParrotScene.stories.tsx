import { expect } from "storybook/test";
import preview from "../../.storybook/preview";
import { ParrotScene, PromptGrass } from "./ParrotScene";

const meta = preview.meta({
  title: "Parrot/Scene",
  component: ParrotScene,
});
export default meta;

const ids = ["005", "005", "003", "014", "009", "015", "007", "010"];

export const ThreadScenes = meta.story({
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 168px)", gap: 16, padding: 16 }}>
      {ids.map((id, index) => (
        <div key={index}>
          <ParrotScene id={id} />
          <PromptGrass id={id} />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const scenes = [...canvasElement.querySelectorAll("svg.parrot-scene")];
    await expect(scenes).toHaveLength(ids.length);
    for (const scene of scenes) {
      await expect(scene).toBeVisible();
      await expect(scene).toHaveAttribute("aria-hidden", "true");
      await expect(scene.querySelector(".parrot-head")).toBeVisible();
      await expect(scene.querySelector(".parrot-eye path")).toBeInTheDocument();
      await expect(scene.querySelector(".parrot-lid path")).toBeInTheDocument();
    }
    await expect(scenes[0]!.isEqualNode(scenes[1]!)).toBe(true);
    // A different perch, blink interval or branch must not count as a different bird.
    const birds = scenes.map((scene) =>
      Array.from(scene.querySelectorAll(".parrot path"), (path) => path.outerHTML).join(""),
    );
    await expect(new Set(birds).size).toBe(new Set(ids).size);
    const strips = [...canvasElement.querySelectorAll(".prompt-grass")];
    await expect(strips).toHaveLength(ids.length);
    for (const strip of strips) await expect(strip.querySelector("path")).toBeVisible();
    await expect(strips[0]!.isEqualNode(strips[1]!)).toBe(true);
    await expect(new Set(strips.map((strip) => strip.innerHTML)).size).toBe(new Set(ids).size);
  },
});
