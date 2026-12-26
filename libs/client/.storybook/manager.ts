import { addons } from "storybook/manager-api";
import { create } from "storybook/theming";
import logo from "../src/icons/tuki.svg";
import "../src/themes/tuki.css";

const token = (name: string) =>
  getComputedStyle(document.documentElement)
    .getPropertyValue("--tuki-" + name)
    .trim();
addons.setConfig({
  theme: create({
    base: "dark",
    brandTitle: "Tuki",
    brandImage: logo,
    brandUrl: "./",
    colorPrimary: token("primary"),
    colorSecondary: token("secondary"),
    appBg: token("background"),
    textColor: token("text"),
    barSelectedColor: token("accent"),
  }),
});
