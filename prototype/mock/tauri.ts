// Browser stand-ins for the Tauri APIs used by ScreenshotTool.
type Handlers = Record<string, (args: any) => unknown>;
export const handlers: Handlers = {};
export const invoke = async <T,>(name: string, args?: any): Promise<T> =>
  handlers[name]?.(args) as T;
export const listen = async (_name: string, _callback: unknown) => () => {};
export const open = async (_options: unknown) => "C:\\Users\\you\\Pictures\\Shipshak";
export const writeImage = async (image: unknown) => { handlers.output?.(image); };
export const getVersion = async () => "0.1.1";
export const writeText = async (_text: string) => {};
export const Image = {
  new: async (bytes: Uint8Array, w: number, h: number) => ({ bytes, w, h, close: async () => {} }),
};
