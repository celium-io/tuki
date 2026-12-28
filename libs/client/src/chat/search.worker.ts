import { visibleText } from "./visibleText";

self.onmessage = ({ data }: { data: string[] }) => {
  self.postMessage(data.map(visibleText));
};
