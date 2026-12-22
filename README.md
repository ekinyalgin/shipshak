<img src="assets/logo.svg" width="72" alt="">

# Shipshak

A small screenshot tool that names files for you. Copy a title, take the screenshot, press Save: the title is already the file name.

The name comes from the Turkish *şipşak*, "in a snap".

![Selecting an area with the Shipshak toolbar](docs/capture.png)

## What it does

- Press **Print Screen**, then drag over an area or click a window.
- **Saves with the text you copied** as the file name, or with the date and time. Characters that file names cannot have, such as `:` or `?`, are cleaned up for you.
- Draw with a pen, lines, arrows and rectangles.
- Pick a color from the screen and copy its HEX code.
- Capture a window even when another one covers part of it.
- Put a background with padding, shadow and rounded corners behind the image.
- Optional tools in Settings: text, numbered steps and blur.

It runs in the tray and has no account, ads or tracking. Your screenshots stay on your computer.

![Choosing the file name and folder](docs/file-name.png)

## Install on Windows

1. Download the `setup.exe` file from [Releases](https://github.com/ekinyalgin/shipshak/releases).
2. Run it. The installer is not code signed, so Windows may show a "Windows protected your PC" screen. If you trust the download, choose **More info**, then **Run anyway**.
3. Shipshak sits in the tray, next to the clock. Right-click its icon and tick **Start with Windows** if you want it ready after every restart.

**Print Screen opens the Windows Snipping Tool instead?** Turn off *Settings > Accessibility > Keyboard > Use the Print screen key to open screen capture*, then quit Shipshak from the tray and start it again.

## Shortcuts

| Key | Action |
|---|---|
| Print Screen | Start a capture |
| Ctrl C | Copy the image |
| Ctrl S | Save the image |
| Ctrl Z | Undo a drawing |
| I | Eyedropper |
| H | Move the selection |
| Esc | Cancel |

## macOS

The code has a macOS version (Command 9 starts a capture), but there is no download yet.

## Build it yourself

You need [Node.js](https://nodejs.org), [Rust](https://rustup.rs) and the [Tauri requirements](https://tauri.app/start/prerequisites/) for your system.

```
npm install
npm run tauri build
```

The Windows installer ends up in `src-tauri/target/release/bundle/nsis`.

To try the interface in a browser with a fake desktop, run `npm run prototype` and open `prototype/shipshak.html`.

## About this project

I made this for myself, with a lot of help from AI, after years of using another screenshot tool. I share it in case it is useful to you too. [Bug reports](https://github.com/ekinyalgin/shipshak/issues) are welcome, but I can't promise support or new features.

[MIT license](LICENSE)
