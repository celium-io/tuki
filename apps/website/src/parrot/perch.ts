import { parrot } from "@tuki/client/parrot";
import { hatch, markup } from "./bird.ts";
import { draw, swarm } from "./swarm.ts";

const flight = 1100;
const still = matchMedia("(prefers-reduced-motion: reduce)");

function replay(element: Element, name: string) {
  element.classList.remove(name);
  // Reading the layout restarts a CSS animation that already ran.
  element.getBoundingClientRect();
  element.classList.add(name);
}

function perch(root: HTMLElement) {
  const svg = root.querySelector("svg")!;
  const canvas = root.querySelector("canvas")!.getContext("2d")!;
  const button = root.querySelector("button")!;
  let bird = parrot(root.dataset.bird!);
  let flying = false;
  let onScreen = false;
  let hovered = false;
  let timer = 0;

  function wait() {
    clearTimeout(timer);
    if (still.matches) return;
    timer = window.setTimeout(() => {
      if (onScreen && !hovered && !document.hidden) change();
      else wait();
    }, Number(root.dataset.every));
  }

  function change() {
    if (flying) return;
    const next = hatch(bird);
    const land = () => {
      bird = next;
      svg.innerHTML = markup(bird);
      flying = false;
      root.classList.remove("flying");
      wait();
    };
    if (still.matches) return land();
    clearTimeout(timer);
    flying = true;
    const specks = swarm(bird, next);
    let start: number | undefined;
    requestAnimationFrame(function step(now) {
      start ??= now;
      const time = (now - start) / flight;
      if (time >= 1) {
        land();
        replay(root, "landed");
        return;
      }
      draw(canvas, specks, time);
      root.classList.add("flying");
      requestAnimationFrame(step);
    });
  }

  button.hidden = false;
  button.addEventListener("click", () => {
    replay(button, "pressed");
    change();
  });
  // Touch leaves no pointer behind to end the pause.
  root.addEventListener("pointerenter", (event) => (hovered = event.pointerType === "mouse"));
  root.addEventListener("pointerleave", () => (hovered = false));
  new IntersectionObserver(([entry]) => (onScreen = !!entry?.isIntersecting)).observe(root);
  still.addEventListener("change", wait);
  wait();
}

document.querySelectorAll<HTMLElement>("[data-bird]").forEach(perch);
