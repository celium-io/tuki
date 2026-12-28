import { indexReply } from "./visibleText";

self.onmessage = ({ data }: { data: string[] }) => {
  self.postMessage(data.map(indexReply));
};
