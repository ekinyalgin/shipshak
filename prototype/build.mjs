// Builds prototype/shipshak.html. Run from the project root: node prototype/build.mjs
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const result = await build({
  configFile: false, root: here("."), logLevel: "warn", plugins: [react()],
  define: { "process.env.NODE_ENV": '"production"' },
  cacheDir: here("../node_modules/.vite-prototype"),
  resolve: { alias: [{ find: /^@tauri-apps\/.*/, replacement: here("./mock/tauri.ts") }] },
  build: { write: false, cssCodeSplit: false, lib: { entry: here("./main.tsx"), formats: ["iife"], name: "ShipshakPrototype" } },
});
const files = [result].flat().flatMap((item) => item.output);
const js = files.find((file) => file.type === "chunk").code.replace(/<\/script/gi, "<\\/script");
const css = files.filter((file) => file.fileName.endsWith(".css")).map((file) => file.source).join("\n");
writeFileSync(here("./shipshak.html"), `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shipshak prototype</title><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>
`);
