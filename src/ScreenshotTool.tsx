import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Image } from "@tauri-apps/api/image";
import { writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  Copy,
  Check,
  ChevronDown,
  FolderOpen,
  Save,
  Settings,
  Crosshair,
  AppWindow,
  Hand,
  Pipette,
  Pencil,
  Minus,
  MoveUpRight,
  Square,
  Undo2,
  EyeOff,
  ListOrdered,
  Type,
  Wallpaper,
  X,
} from "lucide-react";
import "./screenshot.css";
import type { CapturePreferences, ExtraTool } from "./CapturePreferences";
import { backdropFills, backdropPadding, backdropPaddings, composeBackdrop, defaultBackdrop, type BackdropStyle } from "./backdrop";
import presets from "./themePresets.json";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";

type Point = { x: number; y: number };
type Rect = Point & { w: number; h: number };
type Tool =
  "select" | "window" | "pen" | "line" | "arrow" | "rect" | "blur" | "text" | "step" | "eye" | "hand";
type Stroke = { tool: Tool; points: Point[]; color: string; width: number; text?: string; note?: string };
export type CaptureInfo = {
  id: string;
  width: number;
  height: number;
  x: number;
  y: number;
  colors: Record<string, string>;
  theme: string;
  preferences: CapturePreferences;
  windows: (Rect & { title: string })[];
  monitors: Rect[];
  coordinateSpace?: "logical" | "physical";
};
function bounds(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}
/** Label font size in CSS pixels for a stroke width. The other label measures are multiples of it. */
const labelSize = (width: number) => 10 + width * 2.5;
const LABEL_HEIGHT = 1.9, LABEL_PADDING = 0.75, LABEL_CORNER = 0.5, STEP_BADGE = 1.4, STEP_GAP = 0.3;
/** Number color on the white badge; pale drawing colors fall back to dark. */
const badgeInk = (color: string) => (inkOn(color, LABEL_INK_LIMIT) === "#FFFFFF" ? color : "#1B1E22");
// Labels are large and bold: white stays readable (3:1) up to this luminance.
const LABEL_INK_LIMIT = 0.3;
const labelFont = (size: number) => `600 ${size}px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;
/** Averages the area into large cells, so the original detail is not in the output. */
function blurArea(context: CanvasRenderingContext2D, area: Rect, scale: number) {
  const x = Math.max(0, area.x), y = Math.max(0, area.y),
    w = Math.min(context.canvas.width, area.x + area.w) - x, h = Math.min(context.canvas.height, area.y + area.h) - y;
  if (w < 1 || h < 1) return;
  const cell = Math.max(14 * scale, Math.min(32 * scale, Math.min(w, h) / 5));
  const columns = Math.max(1, Math.round(w / cell)), rows = Math.max(1, Math.round(h / cell));
  const pixels = context.getImageData(x, y, w, h).data;
  const sums = new Float64Array(columns * rows * 4);
  for (let py = 0; py < h; py++) {
    const row = Math.floor((py * rows) / h) * columns;
    for (let px = 0; px < w; px++) {
      const from = (py * w + px) * 4, to = (row + Math.floor((px * columns) / w)) * 4;
      sums[to] += pixels[from];
      sums[to + 1] += pixels[from + 1];
      sums[to + 2] += pixels[from + 2];
      sums[to + 3]++;
    }
  }
  const small = document.createElement("canvas");
  small.width = columns;
  small.height = rows;
  const cells = new ImageData(columns, rows);
  for (let i = 0; i < sums.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) cells.data[i + channel] = sums[i + channel] / sums[i + 3];
    cells.data[i + 3] = 255;
  }
  small.getContext("2d")!.putImageData(cells, 0, 0);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(small, 0, 0, columns, rows, x, y, w, h);
  context.restore();
}
/** Text label or numbered step. The point is a label's left middle, or the center of a step's number. */
function paintLabel(context: CanvasRenderingContext2D, stroke: Stroke, scale: number) {
  const size = labelSize(stroke.width) * scale, [p] = stroke.points, step = stroke.tool === "step";
  const half = (size * LABEL_HEIGHT) / 2, ink = inkOn(stroke.color, LABEL_INK_LIMIT);
  const caption = (step ? stroke.note : stroke.text) || "";
  context.save();
  context.font = labelFont(size);
  const textWidth = caption ? context.measureText(caption).width : 0;
  const left = step ? p.x - half : p.x;
  const width = !step ? textWidth + size * LABEL_PADDING * 2
    : caption ? half * 2 + size * (STEP_GAP + LABEL_PADDING) - size * 0.2 + textWidth : half * 2;
  const shape = new Path2D();
  shape.roundRect(left, p.y - half, width, half * 2, step ? half : size * LABEL_CORNER);
  context.fillStyle = stroke.color;
  context.fill(shape);
  const sheen = context.createLinearGradient(0, p.y - half, 0, p.y + half);
  sheen.addColorStop(0, "rgba(255,255,255,.14)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = sheen;
  context.fill(shape);
  // Centers capitals and digits by their real height rather than the font box.
  const write = (text: string, x: number) =>
    context.fillText(text, x, p.y + context.measureText("H").actualBoundingBoxAscent / 2);
  if (step) {
    context.save();
    context.textAlign = "center";
    if (caption) {
      context.fillStyle = "#FFFFFF";
      context.beginPath();
      context.arc(p.x, p.y, (size * STEP_BADGE) / 2, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = badgeInk(stroke.color);
      context.font = labelFont(size * 0.88);
    } else context.fillStyle = ink;
    write(stroke.text || "", p.x);
    context.restore();
  }
  context.fillStyle = ink;
  if (caption) write(caption, step ? p.x + half + size * (STEP_GAP - 0.2) : p.x + size * LABEL_PADDING);
  context.restore();
}
function paint(context: CanvasRenderingContext2D, stroke: Stroke, scale: number) {
  const [a] = stroke.points,
    b = stroke.points[stroke.points.length - 1];
  if (!a || !b) return;
  if (stroke.tool === "blur") {
    blurArea(context, bounds(a, b), scale);
    return;
  }
  if (stroke.tool === "text" || stroke.tool === "step") {
    paintLabel(context, stroke, scale);
    return;
  }
  context.strokeStyle = stroke.color;
  context.lineWidth = stroke.width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  if (stroke.tool === "rect") {
    const r = bounds(a, b);
    context.strokeRect(r.x, r.y, r.w, r.h);
    return;
  }
  context.moveTo(a.x, a.y);
  if (stroke.tool === "pen") {
    if (stroke.points.length === 1) {
      context.fillStyle = stroke.color;
      context.arc(a.x, a.y, stroke.width / 2, 0, Math.PI * 2);
      context.fill();
      return;
    }
    const smooth = (index: number): Point => {
      const before = stroke.points[Math.max(0, index - 1)],
        current = stroke.points[index],
        after = stroke.points[Math.min(stroke.points.length - 1, index + 1)];
      return {
        x: (before.x + 2 * current.x + after.x) / 4,
        y: (before.y + 2 * current.y + after.y) / 4,
      };
    };
    for (let i = 1; i < stroke.points.length - 1; i++) {
      const current = smooth(i),
        next = i + 1 === stroke.points.length - 1 ? b : smooth(i + 1);
      context.quadraticCurveTo(
        current.x,
        current.y,
        (current.x + next.x) / 2,
        (current.y + next.y) / 2,
      );
    }
    context.lineTo(b.x, b.y);
  } else context.lineTo(b.x, b.y);
  context.stroke();
  if (stroke.tool === "arrow") {
    const angle = Math.atan2(b.y - a.y, b.x - a.x),
      length = stroke.width * 4 + 10;
    context.beginPath();
    context.moveTo(
      b.x - length * Math.cos(angle - Math.PI / 6),
      b.y - length * Math.sin(angle - Math.PI / 6),
    );
    context.lineTo(b.x, b.y);
    context.lineTo(
      b.x - length * Math.cos(angle + Math.PI / 6),
      b.y - length * Math.sin(angle + Math.PI / 6),
    );
    context.stroke();
  }
}
type Area = { left: number; top: number; right: number; bottom: number };
/** Black or white text for a hex color; above `limit` luminance the text is black. */
function inkOn(hex: string, limit = 0.179) {
  const [red, green, blue] = [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > limit ? "#000000" : "#FFFFFF";
}
/** Panel attached to a toolbar button, kept inside the monitor's work area. */
function ToolbarPanel({ label, toolbar, anchor, vertical, area, children }: {
  label: string;
  toolbar: RefObject<HTMLDivElement | null>;
  anchor: RefObject<HTMLButtonElement | null>;
  vertical: boolean;
  area: Area;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { panel.current?.focus(); }, []);
  // Runs after every render: the toolbar moves with the selection and its size.
  useLayoutEffect(() => {
    if (!panel.current || !toolbar.current || !anchor.current) return;
    const element = panel.current, gap = 8;
    element.style.maxHeight = "none";
    const bar = toolbar.current.getBoundingClientRect(), button = anchor.current.getBoundingClientRect();
    const w = element.offsetWidth, h = element.offsetHeight;
    const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
    let left: number, top: number, room = area.bottom - area.top - gap * 2;
    if (vertical) {
      left = bar.right + gap + w <= area.right - gap ? bar.right + gap : bar.left - gap - w;
      top = button.bottom - h;
    } else {
      const below = area.bottom - gap - (bar.bottom + gap), above = bar.top - gap - (area.top + gap);
      const under = below >= h || below >= above;
      room = under ? below : above;
      left = button.right - w;
      top = under ? bar.bottom + gap : bar.top - gap - Math.min(h, room);
    }
    element.style.maxHeight = `${room}px`;
    element.style.left = `${clamp(left, area.left + gap, area.right - gap - w)}px`;
    element.style.top = `${clamp(top, area.top + gap, area.bottom - gap - Math.min(h, room))}px`;
  });
  return <div ref={panel} className="capture-panel" role="dialog" aria-label={label} tabIndex={-1}>{children}</div>;
}
export default function ScreenshotTool({
  initialInfo,
}: {
  initialInfo: CaptureInfo;
}) {
  const id = initialInfo.id;
  const canvas = useRef<HTMLCanvasElement>(null),
    magnifier = useRef<HTMLCanvasElement>(null);
  const source = useRef<HTMLCanvasElement | null>(null),
    gesture = useRef<{
      pointer: number;
      start: Point;
      stroke: Stroke | null;
    } | null>(null);
  const [info, setInfo] = useState<CaptureInfo | null>(initialInfo),
    [selection, setSelection] = useState<Rect | null>(null);
  const [tool, setTool] = useState<Tool>("select"),
    [color, setColor] = useState("#FF4757"),
    [width, setWidth] = useState(3);
  const [strokes, setStrokes] = useState<Stroke[]>([]),
    [draft, setDraft] = useState<Stroke | null>(null);
  const [point, setPoint] = useState<Point>({ x: 0, y: 0 }),
    [hex, setHex] = useState("#000000");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [pixelsReady, setPixelsReady] = useState(false);
  const [version, setVersion] = useState("");
  useEffect(() => { void getVersion().then(setVersion, () => {}); }, []);
  const [panel, setPanel] = useState<"save" | "settings" | "backdrop" | null>(null);
  const [backdropOn, setBackdropOn] = useState(false),
    [backdrop, setBackdrop] = useState<BackdropStyle>({ ...defaultBackdrop, ...initialInfo.preferences.backdrop }),
    [backdropWindows, setBackdropWindows] = useState(initialInfo.preferences.backdropWindows || false);
  // Own pixels of a window that was partly covered when the desktop was captured.
  const [windowPixels, setWindowPixels] = useState<{ image: HTMLCanvasElement; x: number; y: number } | null>(null);
  const [labelAt, setLabelAt] = useState<(Point & { step?: string }) | null>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const [extraTools, setExtraTools] = useState<ExtraTool[]>(initialInfo.preferences.extraTools || []);
  const backdropCanvas = useRef<HTMLCanvasElement>(null),
    backdropButton = useRef<HTMLButtonElement>(null);
  const [copiedHex, setCopiedHex] = useState("");
  const [saveFolder, setSaveFolder] = useState(initialInfo.preferences.saveFolder || "");
  const [useDefaultName, setUseDefaultName] = useState(initialInfo.preferences.useDefaultName || false);
  const [saveFormat, setSaveFormat] = useState<"png" | "jpg">(initialInfo.preferences.saveFormat || "png");
  const panelOpen = useRef(false);
  panelOpen.current = panel !== null;
  const saveMenuButton = useRef<HTMLButtonElement>(null),
    settingsButton = useRef<HTMLButtonElement>(null);
  const shown = useRef(false);
  const pendingCopy = useRef(false);
  const preferences = useRef<CapturePreferences | null>(
    initialInfo.preferences,
  );
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const savingActive = useRef(false),
    settingsDirty = useRef(false);
  const resize = useRef<{ pointer: number; handle: string; rect: Rect } | null>(
    null,
  );
  const moving = useRef<{
    pointer: number;
    start: Point;
    rect: Rect;
    strokes: Stroke[];
  } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [toolbarSize, setToolbarSize] = useState({ w: 570, h: 50 });
  const [viewport, setViewport] = useState({ w: innerWidth, h: innerHeight });

  const [ratio, setRatio] = useState(initialInfo.coordinateSpace === "logical" ? 1 : devicePixelRatio);
  const [hoverWindow, setHoverWindow] = useState<
    (Rect & { title: string }) | null
  >(null);
  function remember(patch: Partial<CapturePreferences>) {
    if (!preferences.current) return;
    preferences.current = { ...preferences.current, ...patch };
    settingsDirty.current = true;
    if (savingActive.current) return;
    savingActive.current = true;
    saving.current = (async () => {
      try {
        while (settingsDirty.current) {
          settingsDirty.current = false;
          await invoke("screenshot_save_preferences", {
            preferences: preferences.current,
          });
        }
      } finally {
        savingActive.current = false;
      }
    })();
    void saving.current.catch((failure) =>
      setError(`Settings not saved: ${failure}`),
    );
  }
  const live = useRef({ selection, strokes, tool, busy, pixelsReady, backdropOn, backdrop, ratio });
  live.current = { selection, strokes, tool, busy, pixelsReady, backdropOn, backdrop, ratio };
  const finish = async () => {
    if (preferences.current) remember({});
    live.current.busy = true;
    pendingCopy.current = false;
    setBusy(true);
    try {
      await saving.current;
      await invoke("screenshot_close", { id });
    } catch (failure) {
      setError(String(failure));
      live.current.busy = false;
      setBusy(false);
    }
  };
  // The overlay covers the browser, so the capture closes once the page opens.
  const openProjectPage = async (issues: boolean) => {
    try {
      await invoke("open_project_page", { issues });
      await finish();
    } catch (failure) {
      setError(String(failure));
    }
  };
  useEffect(() => {
    const stop = listen("capture-quit", () => {
      void finish();
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => {
    const changed = () => {
      setRatio(initialInfo.coordinateSpace === "logical" ? 1 : devicePixelRatio);
      setViewport({ w: innerWidth, h: innerHeight });
    };
    window.addEventListener("resize", changed);
    return () => window.removeEventListener("resize", changed);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = initialInfo.theme;
    document.body.classList.add("capture-body");
    document.documentElement.classList.add("capture-host");
    for (const [key, value] of Object.entries({
      ...presets.graphite,
      // Not part of the shared presets; a fresh install has no saved colors.
      "--accent-color": "#0bf4f0",
      "--surface-menu": "#2c2c2c",
      ...initialInfo.colors,
    }))
      document.documentElement.style.setProperty(key, value);
    const accent = initialInfo.colors["--accent-color"];
    document.documentElement.style.setProperty("--accent-ink", accent ? inkOn(accent) : "#000000");
  }, [initialInfo]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const frame = initialInfo;
        if (!alive) return;
        preferences.current = {
          ...frame.preferences,
          theme: frame.theme,
          colors: frame.colors,
        };
        setColor(frame.preferences.color);
        setWidth(frame.preferences.width);
        setRatio(initialInfo.coordinateSpace === "logical" ? 1 : devicePixelRatio);
        let timeout: number | undefined;
        const bytes = await Promise.race([
          invoke<ArrayBuffer>("screenshot_pixels", { id }),
          new Promise<ArrayBuffer>((_, reject) => {
            timeout = window.setTimeout(
              () => reject(new Error("Capture pixels timed out")),
              10000,
            );
          }),
        ]).finally(() => window.clearTimeout(timeout));
        if (!alive) return;
        if (bytes.byteLength !== frame.width * frame.height * 4)
          throw Error("Incomplete capture pixels");
        const image = document.createElement("canvas");
        image.width = frame.width;
        image.height = frame.height;
        image
          .getContext("2d", { willReadFrequently: true })!
          .putImageData(
            new ImageData(
              new Uint8ClampedArray(bytes),
              frame.width,
              frame.height,
            ),
            0,
            0,
          );
        source.current = image;
        setInfo(frame);
        setPixelsReady(true);
      } catch (failure) {
        if (!alive) return;
        setError(String(failure));
        await invoke("screenshot_close", { id, error: String(failure) }).catch(
          () => {},
        );
      }
    })();
    return () => {
      alive = false;
      source.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (!info || !canvas.current || shown.current) return;
    shown.current = true;
    // DOM and hit targets are committed; input is available while source pixels
    // cross IPC. The desktop was already frozen before showing this overlay.
    void invoke("screenshot_ready", { id }).catch((failure) => {
      setError(String(failure));
      void invoke("screenshot_close", { id, error: String(failure) }).catch(
        () => {},
      );
    });
  }, [info, id]);
  useLayoutEffect(() => {
    if (!info || !canvas.current || !source.current || !pixelsReady) return;
    const context = canvas.current.getContext("2d", { willReadFrequently: true })!;
    context.clearRect(0, 0, info.width, info.height);
    context.drawImage(source.current, 0, 0);
    if (windowPixels) context.drawImage(windowPixels.image, windowPixels.x, windowPixels.y);
    if (selection) {
      context.save();
      context.beginPath();
      context.rect(selection.x, selection.y, selection.w, selection.h);
      context.clip();
    }
    for (const stroke of strokes) paint(context, stroke, ratio);
    if (draft) paint(context, draft, ratio);
    if (selection) context.restore();
    if (selection && backdropOn && backdropCanvas.current)
      composeBackdrop(backdropCanvas.current, canvas.current, selection, backdrop, ratio);
    if (pendingCopy.current && !live.current.busy) {
      pendingCopy.current = false;
      void copy();
    }
  }, [info, selection, strokes, draft, pixelsReady, backdropOn, backdrop, ratio, windowPixels]);
  useEffect(() => {
    if (tool !== "eye" || !source.current || !magnifier.current || !info)
      return;
    const context = magnifier.current.getContext("2d")!;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, 143, 143);
    // Center sampled source pixel, retain pixel grid at desktop edges.
    context.drawImage(
      source.current,
      point.x - 6,
      point.y - 6,
      13,
      13,
      0,
      0,
      143,
      143,
    );
    context.strokeStyle = "#000000";
    context.lineWidth = 1;
    for (let i = 0; i <= 13; i++) {
      context.beginPath();
      context.moveTo(i * 11, 0);
      context.lineTo(i * 11, 143);
      context.moveTo(0, i * 11);
      context.lineTo(143, i * 11);
      context.stroke();
    }
    context.strokeStyle = "#FFFFFF";
    context.lineWidth = 2;
    context.strokeRect(66, 66, 11, 11);
  }, [point, tool, info]);
  /** Final image for Copy and Save, with the backdrop when it is on. */
  function renderOutput(r: Rect) {
    const output = document.createElement("canvas");
    if (live.current.backdropOn) {
      composeBackdrop(output, canvas.current!, r, live.current.backdrop, live.current.ratio);
      return output;
    }
    output.width = r.w;
    output.height = r.h;
    output.getContext("2d", { willReadFrequently: true })!.drawImage(canvas.current!, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    return output;
  }
  // Called on Enter, on blur and before another label starts; the input may already be gone.
  function commitLabel() {
    const text = labelInput.current?.value.trim();
    if (labelAt && text)
      setStrokes((previous) => {
        if (!labelAt.step) return [...previous, { tool: "text", points: [{ x: labelAt.x, y: labelAt.y }], color, width, text }];
        const index = previous.map((item) => item.tool).lastIndexOf("step");
        return previous.map((item, i) => (i === index ? { ...item, note: text } : item));
      });
    setLabelAt(null);
  }
  function changeBackdrop(patch: Partial<BackdropStyle>) {
    const next = { ...backdrop, ...patch };
    setBackdrop(next);
    setBackdropOn(true);
    remember({ backdrop: next });
  }
  /** Replaces covered parts of a window with its own content; keeps the visible pixels if that fails. */
  async function loadCoveredWindow(target: Rect) {
    const index = info!.windows.findIndex((item) => item === target);
    const covered = info!.windows.slice(0, index).some((item) =>
      item.x < target.x + target.w && target.x < item.x + item.w && item.y < target.y + target.h && target.y < item.y + item.h);
    if (!covered) return;
    live.current.busy = true;
    setBusy(true);
    let timeout: number | undefined;
    try {
      const bytes = await Promise.race([
        invoke<ArrayBuffer>("screenshot_window_pixels", { id, index }),
        new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error("timed out")), 2000); }),
      ]);
      const image = document.createElement("canvas");
      image.width = target.w;
      image.height = target.h;
      image.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(bytes), target.w, target.h), 0, 0);
      setWindowPixels({ image, x: target.x, y: target.y });
    } catch (failure) {
      console.warn("Covered window content unavailable", failure);
      setError("This window can only be captured as shown. Bring it to the front for a clean capture.");
    } finally {
      window.clearTimeout(timeout);
      live.current.busy = false;
      setBusy(false);
    }
  }
  async function pickFolder() {
    const folder = await open({ directory: true, multiple: false, title: "Capture save folder", defaultPath: preferences.current?.saveFolder || undefined });
    if (typeof folder !== "string") return false;
    setSaveFolder(folder);
    remember({ saveFolder: folder, askSaveFolder: false });
    return true;
  }
  async function changeFolder() {
    if (live.current.busy) return;
    live.current.busy = true;
    setBusy(true);
    setError("");
    try { await pickFolder(); }
    catch (failure) { setError(`Could not choose folder: ${failure}`); }
    finally { live.current.busy = false; setBusy(false); }
  }
  // Show the picked color briefly in the magnifier; any key or click skips the wait.
  useEffect(() => {
    if (!copiedHex) return;
    let closing = false;
    const close = (event?: Event) => {
      event?.preventDefault();
      event?.stopPropagation();
      if (closing) return;
      closing = true;
      void finish();
    };
    const timer = window.setTimeout(close, 900);
    window.addEventListener("keydown", close, true);
    window.addEventListener("pointerdown", close, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("pointerdown", close, true);
    };
  }, [copiedHex]);
  async function saveCapture() {
    const current = live.current;
    if (current.busy || !current.selection || !current.pixelsReady || !canvas.current
      || gesture.current || moving.current || resize.current) return;
    live.current.busy = true;
    setBusy(true);
    setError("");
    let saved = false;
    try {
      const r = current.selection;
      const output = renderOutput(r);
      // Synchronous on purpose: toBlob waits for browser idle time and can stall behind the overlay.
      const encoded = atob(output.toDataURL("image/png").split(",")[1]);
      const png = Array.from(encoded, (character) => character.charCodeAt(0));
      if (preferences.current?.askSaveFolder || !preferences.current?.saveFolder) {
        if (!(await pickFolder())) return;
      }
      await saving.current;
      await invoke<string>("screenshot_save_image", { id, format: preferences.current?.saveFormat || "png", png });
      saved = true;
    } catch (failure) { setError(`Could not save: ${failure}`); }
    finally { live.current.busy = false; setBusy(false); }
    if (saved) await finish();
  }
  async function copy() {
    const current = live.current;
    if (
      current.busy ||
      !current.selection ||
      !canvas.current ||
      gesture.current ||
      moving.current ||
      resize.current
    )
      return;
    if (!current.pixelsReady) {
      pendingCopy.current = true;
      return;
    }
    live.current.busy = true;
    setBusy(true);
    setError("");
    let image: Image | null = null;
    let copied = false;
    try {
      const r = current.selection;
      const output = renderOutput(r);
      const pixels = output.getContext("2d")!.getImageData(0, 0, output.width, output.height);
      image = await Image.new(new Uint8Array(pixels.data.buffer), output.width, output.height);
      await writeImage(image);
      copied = true;
    } catch (failure) {
      setError(`Could not copy: ${failure}`);
    } finally {
      await image?.close().catch(() => {});
      live.current.busy = false;
      setBusy(false);
    }
    if (copied) finish();
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (panelOpen.current && event.key === "Escape") {
        event.preventDefault();
        if (!live.current.busy) setPanel(null);
        return;
      }
      if (
        live.current.busy ||
        (event.target as Element)?.closest("input,select")
      )
        return;
      if (panelOpen.current) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveCapture();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (!live.current.busy) finish();
      }
      if (event.key === "Enter" && (event.target as Element)?.closest("button"))
        return;
      if (
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") ||
        event.key === "Enter"
      ) {
        event.preventDefault();
        void copy();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setStrokes((previous) => previous.slice(0, -1));
      }
      if (!event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key.toLowerCase() === "i") choose("eye");
        if (event.key.toLowerCase() === "h" && live.current.selection)
          choose("hand");
        if (event.key.toLowerCase() === "b" && live.current.selection)
          setBackdropOn((value) => !value);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  function position(event: { clientX: number; clientY: number }): Point {
    const rect = canvas.current!.getBoundingClientRect();
    return {
      x: Math.min(
        tool === "select" ? info!.width : info!.width - 1,
        Math.max(
          0,
          (tool === "select" ? Math.round : Math.floor)(
            ((event.clientX - rect.left) * info!.width) / rect.width,
          ),
        ),
      ),
      y: Math.min(
        tool === "select" ? info!.height : info!.height - 1,
        Math.max(
          0,
          (tool === "select" ? Math.round : Math.floor)(
            ((event.clientY - rect.top) * info!.height) / rect.height,
          ),
        ),
      ),
    };
  }
  function choose(next: Tool) {
    if (
      live.current.busy ||
      (!live.current.pixelsReady && next !== "select" && next !== "window")
    )
      return;
    gesture.current = null;
    resize.current = null;
    moving.current = null;
    setHoverWindow(null);
    setDraft(null);
    setPanel(null);
    setError("");
    if (next === "eye" || next === "select" || next === "window") {
      setSelection(null);
      setStrokes([]);
      setBackdropOn(false);
      setWindowPixels(null);
    }
    if (next === "eye" && info && source.current) setHex(sample(point));
    if (next === "window" || next === "select")
      remember({ selectionMode: next === "window" ? "window" : "area" });
    // Extra tools are not stored here: older Shipshak versions reject unknown tool names.
    else if (next !== "eye" && next !== "text" && next !== "step" && next !== "blur") remember({ tool: next });
    setTool(next);
  }
  function sample(p: Point) {
    const pixel = source
      .current!.getContext("2d")!
      .getImageData(
        Math.min(info!.width - 1, p.x),
        Math.min(info!.height - 1, p.y),
        1,
        1,
      ).data;
    return `#${Array.from(pixel.slice(0, 3))
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()}`;
  }
  const modes = [
    ["select", Crosshair, "Select area"],
    ["window", AppWindow, "Select window"],
    ["eye", Pipette, "Eyedropper (I)"],
  ] as const;
  const drawing = [
    ["hand", Hand, "Move selection (H)"],
    ["pen", Pencil, "Pen"],
    ["line", Minus, "Line"],
    ["arrow", MoveUpRight, "Arrow"],
    ["rect", Square, "Rectangle"],
  ] as const;
  const extras = [
    ["text", Type, "Text"],
    ["step", ListOrdered, "Numbered step"],
    ["blur", EyeOff, "Blur area"],
  ] as const;
  useEffect(() => {
    if (!toolbar.current) return;
    const element = toolbar.current;
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect();
      setToolbarSize((old) =>
        old.w === rect.width && old.h === rect.height
          ? old
          : { w: rect.width, h: rect.height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const selectionCenter = selection ? { x: selection.x + selection.w / 2, y: selection.y + selection.h / 2 } : point;
  const monitor = info?.monitors?.find((m) => selectionCenter.x >= m.x && selectionCenter.x < m.x + m.w && selectionCenter.y >= m.y && selectionCenter.y < m.y + m.h);
  const toolbarArea = monitor
    ? { left: monitor.x / ratio, top: monitor.y / ratio, right: (monitor.x + monitor.w) / ratio, bottom: (monitor.y + monitor.h) / ratio }
    : { left: 0, top: 0, right: viewport.w, bottom: viewport.h };
  const verticalToolbar = !!selection &&
    (selection.y + selection.h) / ratio + 10 + 50 > toolbarArea.bottom - 8;
  const border = selection && backdropOn ? backdropPadding(selection, backdrop) : 0;
  const shortcut = initialInfo.coordinateSpace === "logical" ? "⌘" : "Ctrl";
  const folderName = saveFolder.split(/[\\/]/).filter(Boolean).pop() || "";
  const toolButton = ([value, Icon, label]: (typeof modes)[number] | (typeof drawing)[number] | (typeof extras)[number]) => (
    <button
      key={value}
      title={label}
      aria-label={label}
      aria-pressed={tool === value}
      disabled={
        busy ||
        (!pixelsReady && value !== "select" && value !== "window") ||
        (value !== "select" && value !== "window" && value !== "eye" && !selection)
      }
      onClick={() => choose(value)}
    >
      <Icon />
    </button>
  );
  const saveOptions = (
    <>
      <fieldset disabled={busy}>
        <legend>File name</legend>
        {([
          [true, "Date and time", "Shipshak-20261222-143000"],
          [false, "Copied text", "Copy a name first, then save"],
        ] as const).map(([value, title, note]) => (
          <label key={title} className="capture-choice">
            <input type="radio" name="capture-name" checked={useDefaultName === value} onChange={() => {
              setUseDefaultName(value);
              remember({ useDefaultName: value });
            }} />
            <span><strong>{title}</strong><small>{note}</small></span>
          </label>
        ))}
      </fieldset>
      <section>
        <h3>Save folder</h3>
        <div className="capture-folder">
          <span title={saveFolder}>
            <strong>{folderName || "Not chosen yet"}</strong>
            <small>{saveFolder || "You will be asked on the first save"}</small>
          </span>
          <button disabled={busy} onClick={() => void changeFolder()}><FolderOpen size={15} />{saveFolder ? "Change" : "Choose"}</button>
        </div>
      </section>
    </>
  );
  const style =
    info && selection
      ? {
          left: selection.x / ratio,
          top: selection.y / ratio,
          width: selection.w / ratio,
          height: selection.h / ratio,
        }
      : undefined;
  return (
    <div
      className={`capture-tool ${pixelsReady ? "capture-pixels-ready" : "capture-pixels-pending"} ${tool === "eye" ? "capture-eye" : ""} ${tool === "hand" ? "capture-hand" : ""} ${copiedHex ? "capture-done" : ""}`}
    >
      <canvas
        ref={canvas}
        width={info?.width ?? 1}
        height={info?.height ?? 1}
        className="capture-screen"
        style={
          info
            ? { width: info.width / ratio, height: info.height / ratio }
            : undefined
        }
        onMouseDown={(event) => {
          // Keep focus in the label input that this press opens.
          if (tool === "text" || tool === "step") event.preventDefault();
        }}
        onPointerDown={(event) => {
          if (
            !info ||
            busy ||
            event.button !== 0 ||
            (!pixelsReady && tool !== "select" && tool !== "window")
          )
            return;
          if (panelOpen.current) {
            setPanel(null);
            return;
          }
          const p = position(event);
          setPoint(p);
          if (tool === "eye") {
            live.current.busy = true;
            setBusy(true);
            const picked = sample(p);
            setHex(picked);
            void writeText(picked)
              .then(() => setCopiedHex(picked))
              .catch((failure) => {
                setError(String(failure));
                live.current.busy = false;
                setBusy(false);
              });
            return;
          }
          if (tool === "window") {
            const target = info.windows.find(
              (r) =>
                p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h,
            );
            if (target) {
              setSelection(target);
              setHoverWindow(null);
              setStrokes([]);
              setTool("hand");
              setBackdropOn(backdropWindows);
              void loadCoveredWindow(target);
            }
            return;
          }
          if (tool !== "select" && !selection) return;
          if (tool === "hand" && selection) {
            if (
              p.x < selection.x ||
              p.y < selection.y ||
              p.x >= selection.x + selection.w ||
              p.y >= selection.y + selection.h
            )
              return;
            event.currentTarget.setPointerCapture(event.pointerId);
            moving.current = {
              pointer: event.pointerId,
              start: p,
              rect: selection,
              strokes,
            };
            return;
          }
          if (tool !== "select" && strokes.length >= 50) {
            setError("Drawing limit reached. Undo a stroke to continue.");
            return;
          }
          if ((tool === "text" || tool === "step") && selection) {
            if (labelAt) {
              commitLabel();
              // Steps can be placed one after another without closing the caption first.
              if (tool === "text") return;
            }
            if (p.x < selection.x || p.y < selection.y || p.x >= selection.x + selection.w || p.y >= selection.y + selection.h) return;
            if (tool === "text") setLabelAt(p);
            else {
              const text = String(strokes.filter((item) => item.tool === "step").length + 1);
              setStrokes((previous) => [...previous, { tool, points: [p], color, width, text }]);
              setLabelAt({ ...p, step: text });
            }
            return;
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          const stroke =
            tool === "select" ? null : { tool, points: [p], color, width };
          gesture.current = { pointer: event.pointerId, start: p, stroke };
          if (tool === "select") {
            setSelection(null);
            setStrokes([]);
            setBackdropOn(false);
            setWindowPixels(null);
          } else setDraft(stroke);
        }}
        onPointerMove={(event) => {
          if (!info || (tool === "eye" && live.current.busy)) return;
          const p = position(event);
          setPoint(p);
          if (tool === "eye") setHex(sample(p));
          if (tool === "window")
            setHoverWindow(
              info.windows.find(
                (r) =>
                  p.x >= r.x &&
                  p.y >= r.y &&
                  p.x < r.x + r.w &&
                  p.y < r.y + r.h,
              ) ?? null,
            );
          const movement = moving.current;
          if (movement && movement.pointer === event.pointerId) {
            const x = Math.max(
              0,
              Math.min(
                info.width - movement.rect.w,
                movement.rect.x + p.x - movement.start.x,
              ),
            );
            const y = Math.max(
              0,
              Math.min(
                info.height - movement.rect.h,
                movement.rect.y + p.y - movement.start.y,
              ),
            );
            const dx = x - movement.rect.x,
              dy = y - movement.rect.y;
            setSelection({ ...movement.rect, x, y });
            setStrokes(
              // A blur stays on the pixels it hides instead of moving with the frame.
              movement.strokes.map((stroke) => stroke.tool === "blur" ? stroke : ({
                ...stroke,
                points: stroke.points.map((point) => ({
                  x: point.x + dx,
                  y: point.y + dy,
                })),
              })),
            );
            return;
          }
          const active = gesture.current;
          if (!active || active.pointer !== event.pointerId) return;
          if (active.stroke) {
            let points = [active.start, p];
            if (active.stroke.tool === "pen") {
              points = active.stroke.points.slice();
              const events = event.nativeEvent.getCoalescedEvents?.() ?? [
                event.nativeEvent,
              ];
              for (const item of events.length ? events : [event.nativeEvent]) {
                const next = position(item),
                  last = points[points.length - 1];
                if (
                  points.length < 8192 &&
                  Math.hypot(next.x - last.x, next.y - last.y) >= 0.5
                )
                  points.push(next);
              }
            }
            active.stroke = { ...active.stroke, points };
            setDraft(active.stroke);
          } else setSelection(bounds(active.start, p));
        }}
        onPointerUp={(event) => {
          if (moving.current?.pointer === event.pointerId) {
            moving.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            return;
          }
          const active = gesture.current;
          if (!active || active.pointer !== event.pointerId) return;
          gesture.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          if (active.stroke) {
            const { tool: drawn, points } = active.stroke, size = bounds(points[0], points[points.length - 1]);
            if (drawn !== "blur" || (size.w >= 2 && size.h >= 2)) setStrokes((previous) => [...previous, active.stroke!]);
            setDraft(null);
          } else {
            const r = bounds(active.start, position(event));
            if (r.w < 2 || r.h < 2) setSelection(null);
            else {
              setSelection(r);
              setTool("hand");
            }
          }
        }}
        onPointerCancel={() => {
          if (moving.current) {
            setSelection(moving.current.rect);
            setStrokes(moving.current.strokes);
            moving.current = null;
          }
          if (gesture.current && !gesture.current.stroke) setSelection(null);
          gesture.current = null;
          setDraft(null);
        }}
        onLostPointerCapture={() => {
          if (moving.current) {
            setSelection(moving.current.rect);
            setStrokes(moving.current.strokes);
            moving.current = null;
          }
          if (gesture.current && !gesture.current.stroke) setSelection(null);
          gesture.current = null;
          setDraft(null);
        }}
      />
      {info &&
        (selection ? (
          <>
            <div
              className="capture-shade"
              style={{
                left: 0,
                top: 0,
                width: info.width / ratio,
                height: selection.y / ratio,
              }}
            />
            <div
              className="capture-shade"
              style={{
                left: 0,
                top: (selection.y + selection.h) / ratio,
                width: info.width / ratio,
                height: (info.height - selection.y - selection.h) / ratio,
              }}
            />
            <div
              className="capture-shade"
              style={{
                left: 0,
                top: selection.y / ratio,
                width: selection.x / ratio,
                height: selection.h / ratio,
              }}
            />
            <div
              className="capture-shade"
              style={{
                left: (selection.x + selection.w) / ratio,
                top: selection.y / ratio,
                width: (info.width - selection.x - selection.w) / ratio,
                height: selection.h / ratio,
              }}
            />
          </>
        ) : (
          <div className="capture-shade" style={{ inset: 0 }} />
        ))}
      {selection && backdropOn && (
        <canvas
          ref={backdropCanvas}
          className="capture-backdrop"
          style={{
            left: (selection.x - border) / ratio,
            top: (selection.y - border) / ratio,
            width: (selection.w + border * 2) / ratio,
            height: (selection.h + border * 2) / ratio,
          }}
        />
      )}
      {selection && (
        <div className="capture-selection" style={style}>
          {["n", "ne", "e", "se", "s", "sw", "w", "nw"].map((handle) => (
            <button
              key={handle}
              className={`capture-handle handle-${handle}`}
              aria-label={`Resize selection ${handle}`}
              disabled={busy}
              onPointerDown={(event) => {
                if (busy || event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                gesture.current = null;
                setDraft(null);
                setPanel(null);
                resize.current = {
                  pointer: event.pointerId,
                  handle,
                  rect: selection,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const active = resize.current;
                if (!active || active.pointer !== event.pointerId || !info)
                  return;
                const p = position(event),
                  r = active.rect;
                let left = r.x,
                  right = r.x + r.w,
                  top = r.y,
                  bottom = r.y + r.h;
                if (handle.includes("w"))
                  left = Math.max(0, Math.min(right - 2, p.x));
                if (handle.includes("e"))
                  right = Math.min(info.width, Math.max(left + 2, p.x));
                if (handle.includes("n"))
                  top = Math.max(0, Math.min(bottom - 2, p.y));
                if (handle.includes("s"))
                  bottom = Math.min(info.height, Math.max(top + 2, p.y));
                setSelection({
                  x: left,
                  y: top,
                  w: right - left,
                  h: bottom - top,
                });
              }}
              onPointerUp={(event) => {
                resize.current = null;
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  event.currentTarget.releasePointerCapture(event.pointerId);
              }}
              onPointerCancel={() => {
                if (resize.current) setSelection(resize.current.rect);
                resize.current = null;
              }}
              onLostPointerCapture={() => {
                if (resize.current) setSelection(resize.current.rect);
                resize.current = null;
              }}
            />
          ))}
          <span>
            {selection.w + border * 2} × {selection.h + border * 2}
          </span>
        </div>
      )}
      {labelAt && (
        <div
          key={`${labelAt.x}-${labelAt.y}`}
          className="capture-label"
          style={{
            left: labelAt.x / ratio - (labelAt.step ? (labelSize(width) * LABEL_HEIGHT) / 2 : 0),
            top: labelAt.y / ratio - (labelSize(width) * LABEL_HEIGHT) / 2,
            height: labelSize(width) * LABEL_HEIGHT,
            padding: labelAt.step
              ? `0 ${labelSize(width) * LABEL_PADDING}px 0 ${(labelSize(width) * (LABEL_HEIGHT - STEP_BADGE)) / 2}px`
              : `0 ${labelSize(width) * LABEL_PADDING}px`,
            gap: labelSize(width) * (STEP_GAP + 0.05),
            borderRadius: labelSize(width) * (labelAt.step ? LABEL_HEIGHT / 2 : LABEL_CORNER),
            font: labelFont(labelSize(width)),
            background: color,
            color: inkOn(color, LABEL_INK_LIMIT),
          }}
        >
          {labelAt.step && (
            <span style={{ width: labelSize(width) * STEP_BADGE, height: labelSize(width) * STEP_BADGE, fontSize: "0.88em", color: badgeInk(color) }}>{labelAt.step}</span>
          )}
          <input
            ref={labelInput}
            aria-label={labelAt.step ? `Text for step ${labelAt.step}` : "Label text"}
            placeholder={labelAt.step ? "Optional text" : "Type here"}
            autoFocus
            maxLength={120}
            onBlur={commitLabel}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") commitLabel();
              if (event.key === "Escape") setLabelAt(null);
              // With nothing typed, the capture shortcuts keep working.
              if ((event.ctrlKey || event.metaKey) && !event.currentTarget.value) {
                const pressed = event.key.toLowerCase();
                if (!["z", "c", "s"].includes(pressed)) return;
                event.preventDefault();
                setLabelAt(null);
                if (pressed === "z") setStrokes((previous) => previous.slice(0, -1));
                if (pressed === "c") void copy();
                if (pressed === "s") void saveCapture();
              }
            }}
          />
        </div>
      )}
      {tool === "window" && hoverWindow && (
        <div
          className="capture-window-outline"
          style={{
            left: hoverWindow.x / ratio,
            top: hoverWindow.y / ratio,
            width: hoverWindow.w / ratio,
            height: hoverWindow.h / ratio,
          }}
        >
          <span>{hoverWindow.title || "Window"}</span>
        </div>
      )}
      {tool === "eye" && info && (
        <div
          className="capture-magnifier"
          style={{
            left: Math.min(Math.max(8, point.x / ratio + 24), innerWidth - 175),
            top: Math.min(Math.max(8, point.y / ratio + 24), innerHeight - 200),
          }}
        >
          <canvas ref={magnifier} width={143} height={143} />
          {copiedHex && (
            <div className="capture-picked" style={{ background: hex, color: inkOn(hex) }}>
              <Check size={36} aria-hidden="true" />
            </div>
          )}
          <div className="capture-color" role={copiedHex ? "status" : undefined}>
            <span className="capture-swatch" style={{ background: hex }} />
            <strong>{hex}</strong>
            {copiedHex && <span>Copied</span>}
          </div>
        </div>
      )}
      <div
        ref={toolbar}
        className={`capture-toolbar${verticalToolbar ? " capture-toolbar-vertical" : ""}`}
        style={
          info && selection
            ? {
                left: Math.max(
                  toolbarArea.left + 8,
                  Math.min(
                    toolbarArea.right - toolbarSize.w - 8,
                    verticalToolbar
                      ? (selection.x + selection.w) / ratio + 10
                      : (selection.x + selection.w) / ratio - toolbarSize.w,
                  ),
                ),
                right: "auto",
                top: Math.max(
                  toolbarArea.top + 8,
                  Math.min(
                    toolbarArea.bottom - toolbarSize.h - 8,
                    verticalToolbar
                      ? selection.y / ratio
                      : (selection.y + selection.h) / ratio + 10,
                  ),
                ),
                bottom: "auto",
                maxHeight: Math.max(50, toolbarArea.bottom - toolbarArea.top - 16),
                maxWidth: Math.max(50, toolbarArea.right - toolbarArea.left - 16),
              }
            : undefined
        }
        role="toolbar"
        aria-label="Screenshot tools"
      >
        <div className="capture-group" role="group" aria-label="Capture mode">{modes.map(toolButton)}</div>
        <span className="capture-separator" />
        <div className="capture-group" role="group" aria-label="Draw on selection">
          {drawing.map(toolButton)}
          {extras.filter(([value]) => extraTools.includes(value)).map(toolButton)}
          <input
            type="color"
            title="Drawing color"
            aria-label="Drawing color"
            value={color}
            disabled={busy}
            onChange={(event) => {
              setColor(event.target.value);
              remember({ color: event.target.value });
            }}
          />
          <select
            title="Stroke width"
            aria-label="Stroke width"
            value={width}
            disabled={busy}
            onChange={(event) => {
              const value = Number(event.target.value);
              setWidth(value);
              remember({ width: value });
            }}
          >
            {[2, 3, 5, 8].map((value) => (
              <option key={value} value={value}>
                {value}px
              </option>
            ))}
          </select>
          <button
            title={`Undo (${shortcut} Z)`}
            aria-label="Undo"
            disabled={busy || !strokes.length}
            onClick={() => setStrokes((previous) => previous.slice(0, -1))}
          >
            <Undo2 />
          </button>
        </div>
        <span className="capture-separator" />
        <button
          ref={backdropButton}
          title="Backdrop (B)"
          aria-label="Backdrop"
          aria-haspopup="dialog"
          aria-expanded={panel === "backdrop"}
          aria-pressed={backdropOn}
          disabled={busy || !pixelsReady || !selection}
          onClick={() => {
            if (panel !== "backdrop") setBackdropOn(true);
            setPanel((value) => (value === "backdrop" ? null : "backdrop"));
          }}
        >
          <Wallpaper />
        </button>
        <span className="capture-separator" />
        <div className="capture-group capture-output" role="group" aria-label="Finish">
          <div className="capture-split">
            <button
              className="capture-labeled"
              title={`Save ${saveFormat.toUpperCase()}${folderName ? ` to ${folderName}` : ""} (${shortcut} S)`}
              aria-label="Save image"
              disabled={busy || !pixelsReady || !selection}
              onClick={() => void saveCapture()}
            >
              <Save /><span>Save</span>
            </button>
            <button
              ref={saveMenuButton}
              className="capture-chevron"
              title="File name and folder"
              aria-label="File name and folder"
              aria-haspopup="dialog"
              aria-expanded={panel === "save"}
              disabled={busy}
              onClick={() => setPanel((value) => (value === "save" ? null : "save"))}
            >
              <ChevronDown />
            </button>
          </div>
          <button
            className="capture-labeled capture-primary"
            title={`Copy image (${shortcut} C / Enter)`}
            aria-label="Copy image"
            disabled={busy || !pixelsReady || !selection}
            onClick={() => void copy()}
          >
            <Copy /><span>Copy</span>
          </button>
        </div>
        <span className="capture-separator" />
        <div className="capture-group" role="group" aria-label="Shipshak">
          <button
            ref={settingsButton}
            title="Settings"
            aria-label="Settings"
            aria-haspopup="dialog"
            aria-expanded={panel === "settings"}
            disabled={busy}
            onClick={() => setPanel((value) => (value === "settings" ? null : "settings"))}
          >
            <Settings />
          </button>
          <button title="Cancel (Esc)" aria-label="Cancel capture" disabled={busy} onClick={finish}>
            <X />
          </button>
        </div>
      </div>
      {panel === "backdrop" && (
        <ToolbarPanel key="backdrop" label="Backdrop" toolbar={toolbar} anchor={backdropButton} vertical={verticalToolbar} area={toolbarArea}>
          <header>
            <div>
              <h2>Backdrop</h2>
              <p>Places the capture on a colored background.</p>
            </div>
            <button className="capture-close" title="Close" aria-label="Close backdrop" disabled={busy} onClick={() => setPanel(null)}><X size={16} /></button>
          </header>
          <fieldset disabled={busy}>
            <legend>Background</legend>
            <div className="capture-fills">
              <button title="None" aria-label="No backdrop" aria-pressed={!backdropOn} onClick={() => setBackdropOn(false)}><X size={16} /></button>
              {Object.entries(backdropFills).map(([name, fill]) => (
                <button key={name} title={fill.label} aria-label={fill.label} aria-pressed={backdropOn && backdrop.fill === name}
                  style={{ background: `linear-gradient(135deg, ${fill.from}, ${fill.to})` }} onClick={() => changeBackdrop({ fill: name })} />
              ))}
            </div>
          </fieldset>
          <fieldset disabled={busy || !backdropOn}>
            <legend>Padding</legend>
            <div className="capture-segments capture-segments-three">
              {backdropPaddings.map(([value, title]) => (
                <label key={value}>
                  <input type="radio" name="capture-padding" checked={backdrop.padding === value} onChange={() => changeBackdrop({ padding: value })} />
                  {title}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset disabled={busy || !backdropOn}>
            <legend>Frame</legend>
            <label className="capture-choice"><input type="checkbox" checked={backdrop.shadow} onChange={(event) => changeBackdrop({ shadow: event.target.checked })} />Shadow</label>
            <label className="capture-choice"><input type="checkbox" checked={backdrop.round} onChange={(event) => changeBackdrop({ round: event.target.checked })} />Rounded corners</label>
          </fieldset>
          <label className="capture-choice capture-always">
            <input type="checkbox" checked={backdropWindows} disabled={busy} onChange={(event) => {
              setBackdropWindows(event.target.checked);
              if (event.target.checked) setBackdropOn(true);
              remember({ backdropWindows: event.target.checked, backdrop });
            }} />
            <span>Always add to window captures</span>
          </label>
        </ToolbarPanel>
      )}
      {panel === "save" && (
        <ToolbarPanel key="save" label="File name and folder" toolbar={toolbar} anchor={saveMenuButton} vertical={verticalToolbar} area={toolbarArea}>
          {saveOptions}
        </ToolbarPanel>
      )}
      {panel === "settings" && (
        <ToolbarPanel key="settings" label="Settings" toolbar={toolbar} anchor={settingsButton} vertical={verticalToolbar} area={toolbarArea}>
          <header>
            <div>
              <h2>Settings</h2>
              <p>Changes are kept for the next capture.</p>
            </div>
            <button className="capture-close" title="Close" aria-label="Close settings" disabled={busy} onClick={() => setPanel(null)}><X size={16} /></button>
          </header>
          <fieldset disabled={busy}>
            <legend>File format</legend>
            <div className="capture-segments">
              {([["png", "PNG", "Exact pixels"], ["jpg", "JPG", "Smaller file"]] as const).map(([value, title, note]) => (
                <label key={value}>
                  <input type="radio" name="capture-format" checked={saveFormat === value} onChange={() => {
                    setSaveFormat(value);
                    remember({ saveFormat: value });
                  }} />
                  <strong>{title}</strong>
                  <small>{note}</small>
                </label>
              ))}
            </div>
          </fieldset>
          {saveOptions}
          <fieldset disabled={busy}>
            <legend>Extra tools</legend>
            {extras.map(([value, Icon, title]) => (
              <label key={value} className="capture-choice capture-extra">
                <input type="checkbox" checked={extraTools.includes(value)} onChange={(event) => {
                  const next = event.target.checked ? [...extraTools, value] : extraTools.filter((item) => item !== value);
                  setExtraTools(next);
                  if (!event.target.checked && tool === value) setTool("hand");
                  remember({ extraTools: next });
                }} />
                <Icon size={14} aria-hidden="true" />{title}
              </label>
            ))}
          </fieldset>
          <footer className="capture-about">
            <span>Shipshak {version}</span>
            <button disabled={busy} title="Opens the browser and closes this capture" onClick={() => void openProjectPage(false)}>GitHub</button>
            <button disabled={busy} title="Opens the browser and closes this capture" onClick={() => void openProjectPage(true)}>Report a problem</button>
          </footer>
        </ToolbarPanel>
      )}
      <div className="capture-hint" role="status">
        {error ||
          (busy
            ? "Working…"
            : tool === "eye"
              ? "Click to copy HEX · Esc cancels"
              : selection
                ? tool === "hand"
                  ? `Drag inside selection to move · H hand · ${initialInfo.coordinateSpace === "logical" ? "⌘" : "Ctrl"} C copy · ${initialInfo.coordinateSpace === "logical" ? "⌘" : "Ctrl"} S save`
                  : `${tool === "text" ? "Click to type" : tool === "step" ? "Click to add a number, then type if needed" : tool === "blur" ? "Drag over what to hide" : "Draw"} · H hand · ${initialInfo.coordinateSpace === "logical" ? "⌘" : "Ctrl"} Z undo · ${initialInfo.coordinateSpace === "logical" ? "⌘" : "Ctrl"} C copy · Esc cancels`
                : tool === "window"
                  ? "Click a window · I eyedropper · Esc cancels"
                  : "Drag to select an area · I eyedropper · Esc cancels")}
      </div>
    </div>
  );
}
