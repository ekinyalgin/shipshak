// Draws a fake desktop; returned rectangles are physical pixels, front window first.
export function drawDesktop(w: number, h: number, dpr: number, coveredOnly = false) {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  c.scale(dpr, dpr);
  const W = w / dpr, H = h / dpr;
  const box = (x: number, y: number, bw: number, bh: number, fill: string, r = 0) => {
    c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, bw, bh, r); c.fill();
  };
  const text = (s: string, x: number, y: number, fill: string, font = "13px Segoe UI") => {
    c.fillStyle = fill; c.font = font; c.fillText(s, x, y);
  };
  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#27475c"); bg.addColorStop(1, "#8a6a5c");
  c.fillStyle = bg; c.fillRect(0, 0, W, H);
  ["Projects", "Images", "Notes"].forEach((name, i) => {
    box(24, 24 + i * 84, 44, 36, "#e8b860", 5);
    text(name, 22, 78 + i * 84, "#ffffff", "12px Segoe UI");
  });
  const frame = (x: number, y: number, bw: number, bh: number, title: string, bar: string, body: string, ink: string) => {
    c.save(); c.shadowColor = "rgba(0,0,0,.4)"; c.shadowBlur = 28 * dpr; c.shadowOffsetY = 8 * dpr;
    box(x, y, bw, bh, body, 8); c.restore();
    c.save(); c.beginPath(); c.roundRect(x, y, bw, bh, 8); c.clip();
    c.fillStyle = bar; c.fillRect(x, y, bw, 34);
    text(title, x + 14, y + 22, ink);
    text("\u2212    \u25a1    \u00d7", x + bw - 76, y + 22, ink);
    c.restore();
  };
  const a = { x: W * 0.1, y: H * 0.07, w: W * 0.54, h: H * 0.66 };
  const b = { x: W * 0.46, y: H * 0.24, w: W * 0.47, h: H * 0.6 };
  frame(a.x, a.y, a.w, a.h, "notes.ts - Editor", "#22262b", "#1a1d21", "#c9d1d9");
  c.save(); c.beginPath(); c.rect(a.x, a.y + 34, a.w, a.h - 34); c.clip();
  ["const items = await load();", "", "for (const item of items) {", "  if (!item.ready) continue;", "  render(item);", "}", "", "export function render(item: Item) {", "  return template(item.title);", "}"]
    .forEach((line, i) => {
      text(String(i + 1).padStart(2), a.x + 14, a.y + 64 + i * 23, "#5c6670", "13px Consolas");
      text(line, a.x + 46, a.y + 64 + i * 23, i % 3 ? "#a9c7e8" : "#d9b38c", "13px Consolas");
    });
  c.restore();
  if (!coveredOnly) {
  frame(b.x, b.y, b.w, b.h, "Weekend walk - Browser", "#e4e7ea", "#ffffff", "#33383d");
  c.save(); c.beginPath(); c.rect(b.x, b.y + 34, b.w, b.h - 34); c.clip();
  text("A weekend walk by the lake", b.x + 26, b.y + 78, "#1d2226", "600 22px Segoe UI");
  const sky = c.createLinearGradient(0, b.y + 98, 0, b.y + 98 + b.h * 0.42);
  sky.addColorStop(0, "#9fd0e6"); sky.addColorStop(1, "#f4dcb8");
  c.fillStyle = sky; c.fillRect(b.x + 26, b.y + 98, b.w - 52, b.h * 0.42);
  c.fillStyle = "#4f8068"; c.beginPath();
  c.ellipse(b.x + b.w * 0.5, b.y + 98 + b.h * 0.42, b.w * 0.42, b.h * 0.14, 0, Math.PI, 0); c.fill();
  ["The path starts behind the old station and follows", "the shore for about four kilometres. Bring water,", "the only cafe opens at eleven.", "Bookings: visitor@example.com, 555 0142"]
    .forEach((line, i) => text(line, b.x + 26, b.y + 128 + b.h * 0.42 + i * 24, "#4a5157", "14px Segoe UI"));
  c.restore();
  }
  c.fillStyle = "rgba(22,25,29,.94)"; c.fillRect(0, H - 40, W, 40);
  for (let i = 0; i < 5; i++)
    box(W / 2 - 100 + i * 42, H - 31, 22, 22, ["#4aa3df", "#e8b860", "#7cc48f", "#d97b6c", "#14b8a6"][i], 5);
  text("14:30", W - 54, H - 15, "#ffffff");
  const px = (r: typeof a, title: string) => ({
    title, x: Math.round(r.x * dpr), y: Math.round(r.y * dpr), w: Math.round(r.w * dpr), h: Math.round(r.h * dpr),
  });
  return { canvas, windows: [px(b, "Weekend walk - Browser"), px(a, "notes.ts - Editor")] };
}
