import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ScreenshotTool, { type CaptureInfo } from "../src/ScreenshotTool";
import type { CapturePreferences } from "../src/CapturePreferences";
import { drawDesktop } from "./mock/desktop";
import { handlers } from "./mock/tauri";
import "../src/base.css";
import "./harness.css";

// Colors mirror the installed app's current graphite theme.
let preferences: CapturePreferences = {
  version: 1, color: "#ff2e3f", width: 3, tool: "pen", selectionMode: "area", theme: "graphite",
  colors: {
    "--accent-color": "#0bf4f0", "--disabled-opacity": "0.35", "--line": "#333333",
    "--surface-input": "#1b1b1b", "--surface-menu": "#2c2c2c", "--surface-pane": "#18191c",
    "--surface-panel": "#18191c", "--surface-root": "#18191c", "--surface-selected": "#163c3e", "--surface-sidebar": "#1f2023",
    "--text-muted": "#929292", "--text-primary": "#ffffff", "--text-secondary": "#c2c2c2",
  },
  saveFolder: "C:\\Users\\you\\Pictures\\Shipshak", saveFormat: "jpg", useDefaultName: false, askSaveFolder: false,
};
let serial = 0;
function capture() {
  const width = Math.round(innerWidth * devicePixelRatio), height = Math.round(innerHeight * devicePixelRatio);
  const { canvas, windows } = drawDesktop(width, height, devicePixelRatio);
  const info: CaptureInfo = {
    id: String(++serial), width, height, x: 0, y: 0, colors: preferences.colors, theme: preferences.theme,
    preferences, windows, monitors: [{ x: 0, y: 0, w: width, h: height - Math.round(40 * devicePixelRatio) }],
  };
  return { info, canvas };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Opens with an example selection so the toolbar is visible in place.
async function demoSelection() {
  await pause(250);
  const target = document.querySelector<HTMLCanvasElement>(".capture-screen");
  if (!target) return;
  const original = target.setPointerCapture;
  target.setPointerCapture = () => {};
  const send = (type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 99, button: 0, clientX: innerWidth * x, clientY: innerHeight * y,
  }));
  send("pointerdown", 0.3, 0.2); await pause(40);
  send("pointermove", 0.8, 0.7); await pause(40);
  send("pointerup", 0.8, 0.7);
  target.setPointerCapture = original;
}
function Harness() {
  const [shot, setShot] = useState(capture);
  const [active, setActive] = useState(true);
  const [output, setOutput] = useState("");
  const backdrop = useRef<HTMLDivElement>(null);
  handlers.screenshot_pixels = () => shot.canvas.getContext("2d")!
    .getImageData(0, 0, shot.info.width, shot.info.height).data.buffer;
  handlers.screenshot_window_pixels = ({ index }) => {
    const { x, y, w, h } = shot.info.windows[index];
    return drawDesktop(shot.info.width, shot.info.height, devicePixelRatio, true).canvas.getContext("2d")!.getImageData(x, y, w, h).data.buffer;
  };
  handlers.screenshot_save_preferences = (args) => { preferences = args.preferences; };
  handlers.screenshot_save_image = (args) => {
    setOutput(URL.createObjectURL(new Blob([new Uint8Array(args.png)], { type: "image/png" })));
  };
  handlers.output = ({ bytes, w, h }) => {
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(bytes), w, h), 0, 0);
    setOutput(canvas.toDataURL());
  };
  handlers.screenshot_close = () => setActive(false);
  const start = () => { setOutput(""); setShot(capture()); setActive(true); };
  useEffect(() => { void demoSelection(); }, []);
  useEffect(() => {
    let timer = 0;
    const resized = () => { clearTimeout(timer); timer = window.setTimeout(() => setShot(capture()), 200); };
    addEventListener("resize", resized);
    return () => removeEventListener("resize", resized);
  }, []);
  useEffect(() => {
    if (active) return;
    const key = (event: KeyboardEvent) => { if (event.key === "F2") { event.preventDefault(); start(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [active]);
  useEffect(() => {
    shot.canvas.className = "demo-desktop";
    backdrop.current!.replaceChildren(shot.canvas);
  }, [shot]);
  return <>
    <div ref={backdrop} />
    {active
      ? <ScreenshotTool key={shot.info.id} initialInfo={shot.info} />
      : <div className="demo-start">{output && <><p>Result (prototype only)</p><img src={output} alt="Captured result" /></>}<button onClick={start}>New capture (F2)</button></div>}
  </>;
}
document.addEventListener("contextmenu", (event) => event.preventDefault());
createRoot(document.getElementById("root")!).render(<Harness />);
