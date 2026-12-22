export type BackdropStyle = { fill: string; padding: number; shadow: boolean; round: boolean };
type Rect = { x: number; y: number; w: number; h: number };

export const backdropFills: Record<string, { label: string; from: string; to: string }> = {
  lagoon: { label: "Lagoon", from: "#2dd4bf", to: "#0e7490" },
  dusk: { label: "Dusk", from: "#f6a56f", to: "#a83a6b" },
  sky: { label: "Sky", from: "#a5d8f3", to: "#3b7dd8" },
  meadow: { label: "Meadow", from: "#c9dc7a", to: "#3f8f5f" },
  berry: { label: "Berry", from: "#ef7d8e", to: "#5b2a7a" },
  sand: { label: "Sand", from: "#f3e3c7", to: "#cfa878" },
  light: { label: "Light", from: "#f5f6f7", to: "#dde1e5" },
  dark: { label: "Dark", from: "#3a4047", to: "#15181b" },
};
export const backdropPaddings = [[0.04, "Small"], [0.08, "Medium"], [0.13, "Large"]] as const;
export const defaultBackdrop: BackdropStyle = { fill: "lagoon", padding: 0.08, shadow: true, round: true };
const MAX_PIXELS = 32_000_000;

/** Border added on each side, in source pixels; reduced when the image would exceed the pixel limit. */
export function backdropPadding(rect: Rect, style: BackdropStyle) {
  let padding = Math.max(16, Math.round(Math.max(rect.w, rect.h) * style.padding));
  while (padding > 0 && (rect.w + padding * 2) * (rect.h + padding * 2) > MAX_PIXELS) padding = Math.floor(padding * 0.9);
  return padding;
}
/** Draws the selected pixels on a gradient. `scale` is device pixels per CSS pixel. */
export function composeBackdrop(target: HTMLCanvasElement, source: HTMLCanvasElement, rect: Rect, style: BackdropStyle, scale: number) {
  const padding = backdropPadding(rect, style), fill = backdropFills[style.fill] ?? backdropFills.lagoon;
  const width = rect.w + padding * 2, height = rect.h + padding * 2;
  target.width = width;
  target.height = height;
  // CPU-backed: exports read every pixel back, and toBlob can stall on a GPU canvas.
  const context = target.getContext("2d", { willReadFrequently: true })!;
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, fill.from);
  gradient.addColorStop(1, fill.to);
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  const shape = new Path2D();
  // Covers the 8px Windows 11 corners, which contain desktop pixels.
  shape.roundRect(padding, padding, rect.w, rect.h, style.round ? Math.min(10 * scale, rect.w / 2, rect.h / 2) : 0);
  if (style.shadow) {
    context.save();
    context.shadowColor = "rgba(0,0,0,.42)";
    context.shadowBlur = padding * 0.55;
    context.shadowOffsetY = padding * 0.18;
    context.fillStyle = "#000000";
    context.fill(shape);
    context.restore();
  }
  context.save();
  context.clip(shape);
  context.drawImage(source, rect.x, rect.y, rect.w, rect.h, padding, padding, rect.w, rect.h);
  context.restore();
}
