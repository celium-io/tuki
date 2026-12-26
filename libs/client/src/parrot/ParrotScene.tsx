import { memo, type CSSProperties } from "react";
import { parrotScene } from "./parrotArt";
import { grass, grassWidth } from "./grass";
import { pixelPath, type Layer } from "./parrotPixels";
import "./parrot-scene.css";

function Pixels({ layers }: { layers: Layer[] }) {
  return layers.map(({ color, pixels }) => <path key={color} fill={color} d={pixelPath(pixels)} />);
}

export const PromptGrass = memo(function PromptGrass({ id }: { id: string }) {
  return (
    <svg
      className="prompt-grass"
      viewBox={`0 0 ${grassWidth} 12`}
      preserveAspectRatio="xMinYMax slice"
      aria-hidden="true"
      focusable="false"
    >
      <Pixels layers={grass(id)} />
    </svg>
  );
});

// A draft edit leaves the thread ID unchanged. Keep the paths and animations in place.
export const ParrotScene = memo(function ParrotScene({ id }: { id: string }) {
  const scene = parrotScene(id);
  const { bird } = scene;
  // Mirror the sprite about its feet. Only the tail passes behind the branch.
  const pose = `translate(${scene.perch} 0) scale(-1 1)`;
  return (
    <svg
      className="parrot-scene"
      viewBox="-60 -28 120 38"
      aria-hidden="true"
      focusable="false"
      style={{ "--blink": `${scene.blink}s`, "--bob": `${scene.bob}s` } as CSSProperties}
    >
      <g transform={pose}>
        <g className="parrot-tail">
          <Pixels layers={bird.tail} />
        </g>
      </g>
      <g className="parrot-branch">
        <Pixels layers={scene.branch.bark} />
        <Pixels layers={scene.branch.leaves} />
      </g>
      <g className="parrot" transform={pose}>
        <Pixels layers={bird.body} />
        <g className="parrot-head" data-sleepy={bird.sleepy}>
          <Pixels layers={bird.head} />
          <Pixels layers={bird.top} />
          <g className="parrot-beak">
            <Pixels layers={bird.beak} />
          </g>
          <g className="parrot-eye">
            <Pixels layers={bird.eye} />
          </g>
          <g className="parrot-lid">
            <Pixels layers={bird.lid} />
          </g>
        </g>
        <Pixels layers={bird.wing} />
        <Pixels layers={bird.feet} />
      </g>
    </svg>
  );
});
