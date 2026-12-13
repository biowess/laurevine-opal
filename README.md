<p align="center">
  <img src="assets/banner.png" alt="Laurevine Opal banner" width="80%" />
</p>

<p align="center">
  <strong>A local-first PDF Studio for reading, annotating, reorganizing and comparing documents. Your files never leave your computer.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-45-2A1810?style=flat-square&logo=electron&logoColor=F06D20" alt="Electron 45" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.12-2A1810?style=flat-square&logo=nodedotjs&logoColor=F06D20" alt="Node.js 22.12 or newer" />
  <img src="https://img.shields.io/badge/JavaScript-ES_modules-2A1810?style=flat-square&logo=javascript&logoColor=F06D20" alt="JavaScript ES modules" />
  <img src="https://img.shields.io/badge/HTML5-2A1810?style=flat-square&logo=html5&logoColor=F06D20" alt="HTML5" />
  <img src="https://img.shields.io/badge/CSS-2A1810?style=flat-square&logo=css&logoColor=F06D20" alt="CSS" />
  <br />
  <img src="https://img.shields.io/badge/PDF.js-6.5.438-B94712?style=flat-square&labelColor=2A1810" alt="PDF.js 6.5.438" />
  <img src="https://img.shields.io/badge/pdf--lib-2.11.1-B94712?style=flat-square&labelColor=2A1810" alt="pdf-lib 2.11.1" />
  <img src="https://img.shields.io/badge/fontkit-2.0.12-B94712?style=flat-square&labelColor=2A1810" alt="fontkit 2.0.12" />
  <img src="https://img.shields.io/badge/qpdf-12.4.3-B94712?style=flat-square&labelColor=2A1810" alt="qpdf 12.4.3" />
  <img src="https://img.shields.io/badge/pdfcpu-0.16.4-B94712?style=flat-square&labelColor=2A1810" alt="pdfcpu 0.16.4" />
  <img src="https://img.shields.io/badge/sharp-0.35.6-B94712?style=flat-square&labelColor=2A1810&logo=sharp&logoColor=F06D20" alt="sharp 0.35.6" />
  <img src="https://img.shields.io/badge/pixelmatch-8.0.0-B94712?style=flat-square&labelColor=2A1810" alt="pixelmatch 8.0.0" />
  <img src="https://img.shields.io/badge/jsdiff-9.0.0-B94712?style=flat-square&labelColor=2A1810" alt="jsdiff 9.0.0" />
  <img src="https://img.shields.io/badge/Lucide-0.469.0-B94712?style=flat-square&labelColor=2A1810&logo=lucide&logoColor=F06D20" alt="Lucide 0.469.0" />
  <img src="https://img.shields.io/badge/electron--builder-26.18.1-B94712?style=flat-square&labelColor=2A1810" alt="electron-builder 26.18.1" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/VERSION-1.0.0-F06D20?style=flat-square&labelColor=2A1810" alt="Version 1.0.0" />
  <img src="https://img.shields.io/badge/PLATFORMS-Windows_x64_%7C_Linux_x64-F06D20?style=flat-square&labelColor=2A1810" alt="Windows and Linux x64" />
  <img src="https://img.shields.io/badge/TELEMETRY-none-F06D20?style=flat-square&labelColor=2A1810" alt="No telemetry" />
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/LICENSE-Apache_2.0-F06D20?style=flat-square&labelColor=2A1810" alt="Apache 2.0" /></a>
  <a href="https://github.com/biowess/laurevine-opal/issues"><img src="https://img.shields.io/github/issues/biowess/laurevine-opal?style=flat-square&label=ISSUES&labelColor=2A1810&color=F06D20" alt="Open issues" /></a>
</p>

<p align="center">
  <img src="assets/demo.gif" alt="Opening, annotating and reorganizing a PDF in Laurevine Opal" width="90%" />
</p>

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
  - [Reading and Navigation](#reading-and-navigation)
  - [Annotations](#annotations)
  - [Page Organizer](#page-organizer)
  - [Text, Images and Signatures](#text-images-and-signatures)
  - [Compare](#compare)
  - [Research](#research)
  - [Processing and Security](#processing-and-security)
- [Life of a PDF](#life-of-a-pdf)
- [Getting Started](#getting-started)
- [Keyboard Shortcuts](#keyboard-shortcuts)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Privacy and Security](#privacy-and-security)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [License and Acknowledgements](#license-and-acknowledgements)

---

## Overview

Opal is a desktop application for people who spend real time inside PDFs: students marking up course material, researchers reading two papers side by side, and anyone who has ever had to merge twelve scans five minutes before a deadline.

It gives you a ribbon interface, tabs, and four focused workspaces (**Reader**, **Organizer**, **Compare** and **Research**) without asking for an account, a subscription or an internet connection. It is built with Electron and plain HTML, CSS and JavaScript, with no frontend framework and no bundler.

> [!NOTE]
> **Project status:** version 1.0.0 is feature complete in source but still in pre-validation. The [release checklist](docs/RELEASE-CHECKLIST.md) has not been completed, so keep a copy of anything important.

---

## Features

### Reading and Navigation

- **Single, continuous and two-page** layouts, including right-to-left spreads.
- Fit page, fit width and custom zoom, with lazy rendering that keeps large documents responsive.
- Thumbnails, outline bookmarks, embedded attachments and document properties.
- Full-document text search and text selection.
- **Reading mode** (`F9`) and full screen (`F11`) when the interface should get out of the way.
- Tabs, recent files, session restore and password-protected documents.

<p align="center">
  <img src="assets/screenshots/01.png" alt="The Reader with thumbnails and outline" />
</p>

### Annotations

- Highlight, underline, strikethrough and squiggly markup.
- Sticky notes, text comments and callouts.
- Freehand pen, eraser, lines, arrows, rectangles and ellipses, with colour, opacity and stroke controls.
- Undo and redo, plus autosave with a recovery copy.
- Export to **Markdown**, or to a **PDF copy** with standard embedded annotations.

<p align="center">
  <img src="assets/screenshots/02.png" alt="Annotated page with the annotations panel" />
</p>

### Page Organizer

- A page grid with multi-selection and drag-and-drop reordering that is staged before you commit.
- Rotate, delete, duplicate, crop, insert blank pages and import pages from another PDF.
- **Merge**, **split** (by ranges, single pages, equal groups or boundaries) and **extract**.
- Blank-page detection and export of selected pages as images.

<p align="center">
  <img src="assets/screenshots/03.png" alt="The Organizer with several pages selected" />
</p>

### Text, Images and Signatures

- Text boxes and images placed directly on the page.
- Drawn, typed or image signatures, saved for reuse.
- Watermarks, headers, footers and page numbers.
- AcroForm filling, saved to a new copy.
- Ten bundled document font families, including Arabic faces.

<p align="center">
  <img src="assets/screenshots/04.png" alt="Placing a signature and watermark" />
</p>

### Compare

Open two PDFs and view them **side by side** or as an **overlay**. Opal compares both the rendered pixels and the extracted text, lets you step from one difference to the next, and writes the findings to a Markdown report.

<p align="center">
  <img src="assets/screenshots/05.png" alt="Two versions of a document being compared" />
</p>

### Research

Read a primary and a secondary source in a split view with synchronized scrolling. Notes are linked to the page they came from and can be exported to Markdown.

<p align="center">
  <img src="assets/screenshots/06.png" alt="The Research workspace with page-linked notes" />
</p>

### Processing and Security

| Tool | What it does |
| --- | --- |
| **Compress** | Light, Balanced, Strong or custom structural compression with `qpdf` |
| **Optimize images** | Downscales and re-encodes eligible embedded images with `pdfcpu` and `sharp` |
| **Batch** | Queues work across many files, so one failure does not stop the rest |
| **Protect** | AES-256 or AES-128 password protection |
| **Metadata** | Edits title, author, subject, keywords and dates into a new copy |
| **Print** | Native printing of all pages, the current page or a range |

**And the rest:** a command palette, 36 interface themes (23 light, 13 dark) and locally stored preferences.

---

## Life of a PDF

The one rule Opal is built around: **your original is evidence, not a scratchpad.**

```mermaid
flowchart TD
    F([Your PDF on disk]) -->|native dialog| M{{Main process}}
    M -->|opaque ID, never a path| R[Renderer]
    M -->|bounded byte ranges| R
    R --> V[PDF.js draws only what you see]

    R -->|highlight, note, ink| S[(Sidecar JSON<br/>with recovery copy)]
    R -->|merge, split, compress, export| J[Worker or bundled binary]

    J --> T[Temporary file]
    S -.->|export annotated copy| J
    T --> C{Passes checks?}
    C -->|yes| N([New PDF, renamed into place])
    C -->|no| X([Discarded with a clear error])

    F -. untouched .- N

    classDef file fill:#F06D20,stroke:#B94712,color:#fff
    classDef core fill:#2A1810,stroke:#F06D20,color:#FFF7F0
    classDef step fill:#FFEBDD,stroke:#B94712,color:#2A1810
    class F,N file
    class M,R core
    class V,S,J,T,C,X step
```

---

## Getting Started

### Requirements

| Requirement | Needed for |
| --- | --- |
| Windows x64 or Linux x64 | Running Opal |
| Node.js 22.12 or newer, with npm | Running and building from source |

`qpdf`, `pdfcpu`, PDF.js and all fonts ship with the project. There is nothing else to install.

### Download

Prebuilt **Linux AppImage (x64)** and **Windows (x64)** installers are available on the [Releases](https://github.com/biowess/laurevine-opal/releases) page, along with SHA-256 checksums so you can verify your download.

### Run from source

```bash
git clone https://github.com/biowess/laurevine-opal.git
cd laurevine-opal
npm ci
npm start
```

### Build an installer

Build each target on its own operating system. Output lands in `dist/`.

```bash
npm run dist:win     # Windows NSIS installer
npm run dist:linux   # Linux AppImage
```

macOS and ARM64 are not supported in 1.0.0.

---

## Keyboard Shortcuts

`Mod` is `Ctrl` on Windows and Linux.

| Action | Shortcut |
| --- | --- |
| Command palette | `Mod+K` or `Mod+Shift+P` |
| Open, save, save as | `Mod+O`, `Mod+S`, `Mod+Shift+S` |
| Print | `Mod+P` |
| Find in document | `Mod+F` |
| Zoom in, out, reset | `Mod+=`, `Mod+-`, `Mod+0` |
| Previous, next page | `PageUp`, `PageDown` |
| Undo, redo annotation | `Mod+Z`, `Mod+Y` |
| Reading mode, full screen | `F9`, `F11` |
| Settings | `Mod+,` |

---

## Architecture

```mermaid
flowchart LR
    UI["Renderer<br/>vanilla HTML, CSS, JS"] <-->|window.opal| P["Preload<br/>allow-listed bridge"]
    P <-->|validated IPC| Main["Main process<br/>files, dialogs, processes"]
    Main --> W["Worker threads<br/>pdf-lib, visual compare"]
    Main --> B["Bundled binaries<br/>qpdf, pdfcpu"]
    Main --> D[("User data<br/>annotations, session")]
```

| Layer | Path | Responsibility |
| --- | --- | --- |
| **Main** | `main/` | App lifecycle, security policy, filesystem, dialogs and processes |
| **Preload** | `preload/` | The only bridge between the two worlds |
| **Renderer** | `renderer/` | Interface, state and PDF rendering |
| **Shared** | `shared/` | IPC contract, limits and payload validators |

More detail lives in [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`docs/features/`](docs/features).

---

## Project Structure

```text
.
├── main/           Electron main process, services and workers
├── preload/        Context bridge (window.opal)
├── renderer/       UI, styles, fonts, icons and vendored PDF.js
├── shared/         Constants and IPC contracts
├── resources/bin/  qpdf and pdfcpu for Windows and Linux
├── tests/          Node test suite
├── tools/          Project checks and icon generation
└── docs/           Feature notes and release checklist
```

---

## Privacy and Security

- **No telemetry, accounts, cloud services or auto-update.** Opal needs no network at runtime.
- The renderer is **sandboxed**, with context isolation on, Node integration off and a restrictive Content Security Policy.
- Navigation, new windows and permission requests are denied.
- File paths stay in the main process. The interface only ever sees opaque IDs.
- PDFs are treated as **untrusted input**, and embedded PDF JavaScript is disabled.
- `qpdf` and `pdfcpu` run without a shell. Passwords are passed over `stdin`, never on the command line.

---

## Known Limitations

- **No OCR.** Scanned PDFs can be viewed and annotated but not searched.
- **No editing of existing PDF text.** Annotate or overlay it instead.
- **No cryptographic signatures.** Signatures are visual, and rewriting a signed PDF invalidates its existing signature.
- **XFA forms** are not supported.
- Merging, splitting and extracting can drop bookmarks, form fields and other document structure. Annotations stay with the original file.
- Printing uses rasterized pages.
- Some settings are marked *Unavailable* in this version.

---

## Contributing

Bug reports and ideas are welcome on the [issue tracker](https://github.com/biowess/laurevine-opal/issues). Please include your operating system, the steps to reproduce and, if you can share it, a small PDF that shows the problem.

```bash
npm run dev     # launch with DevTools
npm run check   # syntax, icons, CSS tokens and IPC parity
npm test        # test suite
```

---

## License and Acknowledgements

Laurevine Opal is released under the **Apache License 2.0**. See [`LICENSE.txt`](LICENSE.txt) and [`NOTICE`](NOTICE). Copyright © Biowess.

It stands on excellent open-source work, including Electron, PDF.js, pdf-lib, qpdf, pdfcpu, sharp and libvips, pixelmatch, jsdiff and Lucide. Each keeps its own license, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

<p align="center">
  <sub>Made by <a href="https://github.com/biowess">Biowess</a>, part of the Laurevine family.</sub>
</p>
