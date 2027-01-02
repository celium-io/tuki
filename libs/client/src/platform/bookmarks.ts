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
  selected: number;
  tabs: { key: number; title: string }[];
  warning?: string;
  icon?: string;
}

export interface BookmarkHost {
  layout(
    id: string,
    url: string,
    bounds: Omit<import("./browser").BrowserBounds, "zoom"> | null,
  ): Promise<void>;
  action(id: string, command: "menu" | "select" | "close" | "forget", tab?: number): Promise<void>;
  watch(listener: (page: BookmarkPageState) => void): () => void;
}
