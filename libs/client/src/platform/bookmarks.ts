export interface Bookmark {
  id: string;
  name: string;
  url: string;
  pinned: boolean;
  icon?: string;
}

export interface BookmarkPageState {
  id: string;
  origin: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  warning?: string;
  icon?: string;
}

export interface BookmarkHost {
  layout(
    id: string,
    url: string,
    bounds: Omit<import("./browser").BrowserBounds, "zoom"> | null,
  ): Promise<void>;
  action(
    id: string,
    command: "back" | "forward" | "reload" | "home" | "external" | "forget",
  ): Promise<void>;
  watch(listener: (page: BookmarkPageState) => void): () => void;
}
