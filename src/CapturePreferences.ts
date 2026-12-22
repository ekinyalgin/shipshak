import type { BackdropStyle } from "./backdrop";
export type ExtraTool = "text" | "step" | "blur";
export type CapturePreferences = {
  version: number;
  color: string;
  width: number;
  tool: "hand" | "pen" | "line" | "arrow" | "rect";
  selectionMode: "area" | "window";
  theme: string;
  colors: Record<string, string>;
  saveFolder: string;
  saveFormat: "png" | "jpg";
  useDefaultName: boolean;
  askSaveFolder: boolean;
  backdrop?: BackdropStyle;
  backdropWindows?: boolean;
  /** Optional toolbar tools that are switched on; none by default. */
  extraTools?: ExtraTool[];
};
