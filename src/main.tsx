import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createRoot } from "react-dom/client";
import type { CaptureInfo } from "./ScreenshotTool";
import "./base.css";
const screenshotModule = () => import("./ScreenshotTool");
const ScreenshotTool = React.lazy(screenshotModule);
function CaptureHost() {
  const [frame, setFrame] = useState<CaptureInfo | null>(null);
  useEffect(() => {
    let alive = true;
    const stops: (() => void)[] = [];
    void (async () => {
      const start = await listen<CaptureInfo>(
        "capture-start",
        ({ payload }) => {
          if (alive) setFrame(payload);
        },
      );
      if (!alive) {
        start();
        return;
      }
      stops.push(start);
      const reset = await listen<string>("capture-reset", ({ payload }) => {
        if (alive)
          setFrame((current) => (current?.id === payload ? null : current));
      });
      if (!alive) {
        reset();
        return;
      }
      stops.push(reset);
      // Load the editor while hidden; the hotkey only supplies fresh source pixels.
      await screenshotModule();
      const pending = await invoke<CaptureInfo | null>("screenshot_host_ready");
      if (alive && pending) setFrame(pending);
    })().catch((error) => {
      if (alive)
        void invoke("screenshot_close", { error: String(error) }).catch(
          () => {},
        );
    });
    return () => {
      alive = false;
      for (const stop of stops) stop();
    };
  }, []);
  return frame ? (
    <React.Suspense fallback={null}>
      <ScreenshotTool key={frame.id} initialInfo={frame} />
    </React.Suspense>
  ) : null;
}

document.documentElement.classList.add("capture-host");
document.body.classList.add("capture-body");
document.addEventListener("contextmenu", event => event.preventDefault());
createRoot(document.getElementById("root")!).render(<CaptureHost />);
