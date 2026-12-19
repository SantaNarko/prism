<p align="center">
  <img src="assets/icon.png" width="120" alt="Prism icon">
</p>

<h1 align="center">Prism</h1>

<p align="center">
  A free, open-source photo editor for <b>Windows</b>, <b>macOS</b> and <b>Linux</b>.<br>
  Layers, brushes, selections, text, filters and Photoshop (PSD) files. No account, no subscription.
</p>

<p align="center">
  <a href="https://github.com/Vakajank-cy/prism/releases/latest"><b>Download the latest version</b></a>
</p>

<p align="center"><img src="docs/screenshot.png" alt="Prism screenshot" width="900"></p>

---

## Features

**Layers**
- Unlimited layers with opacity, 16 blend modes (Multiply, Screen, Overlay, Soft Light, Color…), show/hide and lock
- Drag to reorder, duplicate, merge down, merge visible, flatten, layer via copy (Ctrl+J)
- Editable **text layers** and **shape layers**

**Tools**
| Tool | Key | |
|---|---|---|
| Move | V | Moves the layer or just the selected pixels (Alt copies), arrow keys nudge |
| Rectangular / Elliptical Marquee | M | Shift adds, Alt subtracts, feather |
| Lasso | L | Free-hand selections |
| Magic Wand | W | Tolerance, contiguous, sample all layers |
| Crop | C | Handles, rule-of-thirds grid |
| Eyedropper | I | Alt picks the background color |
| Brush / Pencil / Eraser | B / N / E | Size, hardness, opacity, Shift draws straight lines |
| Clone Stamp | S | Alt-click a source, then paint |
| Blur / Sharpen | R | Soften or sharpen just where you paint |
| Dodge / Burn / Sponge | O | Lighten, darken or take colour away where you paint (with strength) |
| Paint Bucket / Gradient | G | Linear and radial gradients |
| Text | T | Any installed font, size, bold, italic, alignment |
| Shapes | U | Rectangle, rounded rectangle, ellipse, triangle, star, line |
| Hand / Zoom | H / Z | Space for the hand, Alt+wheel or Ctrl+wheel to zoom |

**Free Transform** (Ctrl+T): scale, rotate and move a layer or a selection.

**Adjustments**: Brightness/Contrast, Hue/Saturation, Levels, Exposure (with warmth and vibrance), **Auto Tone**, **Auto Contrast**, **Color Balance**, **Photo Filter**, Black & White, Sepia,
Invert, Threshold, Posterize. **Filters**: Gaussian Blur, Motion Blur, Sharpen, Add Noise, Pixelate, Emboss, Find Edges,
Vignette. All of them have a live preview and work inside the selection.

**Layer styles**: Drop Shadow, Outer Glow and Stroke (in the foreground colour).

**View**: grid over the picture (Ctrl+') in 10–200 px steps.

**Image**: Image Size, Canvas Size (with anchor), rotate, flip, crop to selection, trim.

**Files**
- Opens PNG, JPEG, WebP, GIF, BMP, **PSD** (with layers) and Prism's own `.prism` projects
- Saves `.prism` (keeps text layers editable) and **PSD** (opens in Photoshop with layers)
- Exports PNG, JPEG and WebP
- Copy and paste pictures between Prism and other apps, drag and drop files, several images in tabs
- Full undo history (click any step to go back)
- **Open Recent** in the File menu, for pictures and projects

**English and Lithuanian** (Edit → Language).

## Install

| System | File |
|---|---|
| Windows 10/11 | `Prism-Setup-x.y.z-Windows.exe` or `Prism-x.y.z-Windows-portable.exe` |
| macOS 12 or newer (Apple Silicon and Intel) | `Prism-x.y.z-macOS.dmg` |
| Linux (x86_64) | `Prism-x.y.z-Linux-x86_64.AppImage` |
| Android | `Prism.apk` (allow "Install unknown apps") |
| iPhone / iPad | `Prism.ipa` (install with AltStore or Sideloadly) |
| Any browser (no install) | `Prism.html`: open it in Chrome, Edge, Safari or Firefox |

Prism is not code-signed yet. On Windows click **More info → Run anyway**; on macOS right-click the app and choose **Open**.

## Build it yourself

```bash
npm ci
npm start          # build and run
npm run dist       # make an installer for your system
```

Every build runs an automatic self-test (`npx electron . --selftest`) that paints, selects, fills, moves, adds text and
shapes, runs filters, crops, rotates, and saves and reopens `.prism`, PSD, PNG, JPEG and WebP files, checking the pixels
at each step.

## How it is made

Prism is an Electron app. Everything is drawn with the HTML canvas; each layer is its own canvas, and undo uses
copy-on-write snapshots, so history is cheap. PSD files are read and written with [ag-psd](https://github.com/Agamnentzar/ag-psd).
Icons are from [Lucide](https://lucide.dev).

## Changes

### 1.1.0
- Retouch brushes: Blur, Sharpen, Dodge, Burn and Sponge (R / O) with a strength slider
- New adjustments: Auto Tone, Auto Contrast, Color Balance, Photo Filter
- Layer styles: Drop Shadow, Outer Glow, Stroke
- File → Open Recent (pictures too)
- View → Show Grid and Grid Size
- The self-test now checks 41 things on every build


## Windows installer

The Windows installer is made with [Nova Setup](https://github.com/Vakajank-cy/nova-setup). It needs no administrator rights, replaces an older Prism installation, and adds Prism to **Settings → Apps** with an uninstaller. If Windows SmartScreen warns you, choose **More info → Run anyway**. See the [code signing policy](CODE_SIGNING.md).

## License

[MIT](LICENSE) © 2026 Vakaris Jonas Jankauskas
