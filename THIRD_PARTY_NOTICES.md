# Third-party notices

Laurevine Opal is licensed under the Apache License, Version 2.0 (see `LICENSE.txt` and `NOTICE`). It bundles or depends on the following third-party software, fonts, icons, and native binaries.

| Component | Version | Use | License | Location / Source |
|---|---|---|---|---|
| Electron | 45.6.1 | Desktop runtime (devDependency, bundled at packaging time) | MIT | https://github.com/electron/electron |
| electron-builder | 26.18.1 | Packaging tool (devDependency, not bundled in app) | MIT | https://github.com/electron-userland/electron-builder |
| Spline Sans | — | Interface typeface | SIL Open Font License 1.1 | `renderer/fonts/OFL.txt` |
| TeX Gyre Heros, TeX Gyre Termes | — | Document fonts (overlays, watermarks, headers/footers) | GUST Font License (LPPL 1.3c) | `renderer/fonts/tex-gyre-*/GUST-FONT-LICENSE.txt`, `LICENSE.txt`; https://www.gust.org.pl/projects/e-foundry/tex-gyre |
| Inter, Lato, EB Garamond, Playfair Display, JetBrains Mono, OpenDyslexic, Noto Sans Arabic, Amiri | — | Document fonts (overlays, watermarks, headers/footers) | SIL Open Font License 1.1 | `renderer/fonts/<name>/OFL.txt` |
| `@cantoo/fontkit` | 2.0.12 | Font subsetting and shaping for embedded fonts (worker) | MIT | https://github.com/cantoo-scribe/fontkit |
| `@cantoo/fontkit` transitive deps | `brotli` 1.3.3; `base64-js`; `dfa` 1.2.0; `restructure` 3.0.2; `fflate` | Transitive runtime dependencies | MIT | `node_modules/` |
| Lucide (`lucide-static`) | 0.469.0 | Interface icons (`renderer/assets/icons/lucide`, `renderer/src/ui/icon-data.js`) | ISC | `renderer/vendor/lucide-LICENSE.txt`; https://lucide.dev |
| PDF.js (`pdfjs-dist`) | 6.5.438 | PDF parsing and rendering; vendored runtime assets (library, worker, CMaps, standard fonts, ICC profile, WASM) | Apache-2.0 | `renderer/vendor/pdfjs/LICENSE`; https://github.com/mozilla/pdf.js |
| PDF.js bundled data | 6.5.438 | Adobe CMaps; Foxit standard fonts; Liberation fonts; ICC profile | Per upstream files | `renderer/vendor/pdfjs/cmaps/LICENSE`, `standard_fonts/LICENSE_FOXIT`, `standard_fonts/LICENSE_LIBERATION`, `iccs/LICENSE` |
| PDF.js bundled WASM | 6.5.438 | OpenJPEG (JPEG 2000), JBIG2 decoder, QCMS (color management) | Per upstream files | `renderer/vendor/pdfjs/wasm/LICENSE_*` |
| `@cantoo/pdf-lib` | 2.11.1 | JavaScript PDF mutation library (main/worker process only) | MIT | https://github.com/cantoo-scribe/pdf-lib; notice below |
| `@cantoo/pdf-lib` transitive deps | `tslib` 2.9.1; `culori` 4.0.2; `fflate` 0.8.4; `node-html-better-parser` 1.5.9; `html-entities` 2.6.0 | Transitive runtime dependencies of `@cantoo/pdf-lib` | `tslib`: 0BSD; others: MIT | `node_modules/`; versions pinned in `package-lock.json` |
| `pixelmatch` | 8.0.0 | Image pixel difference over normalized rasterized pages | ISC | https://github.com/mapbox/pixelmatch; `node_modules/pixelmatch/LICENSE` |
| `pixelmatch` transitive dep | `pngjs` 7.0.0 | Transitive dependency of `pixelmatch` (not imported directly by Opal) | MIT | `node_modules/pngjs/LICENSE`; pinned in `package-lock.json` |
| `diff` (`jsdiff`) | 9.0.0 | Textual diff over page-aware extracted text | BSD-3-Clause | https://github.com/kpdecker/jsdiff; `node_modules/diff/LICENSE` |
| `sharp` | 0.35.6 | Native processing of extracted embedded image objects & raster normalization (main process only) | Apache-2.0 | https://github.com/lovell/sharp; `node_modules/sharp/LICENSE` |
| `sharp` native packages | `@img/sharp-<platform>-<arch>` 0.35.6; `@img/sharp-libvips-<platform>-<arch>` 1.3.5; wasm32 variants | Platform-specific native bindings and prebuilt `libvips` | Bindings: Apache-2.0; **`libvips`: LGPL-3.0-or-later** (wasm32: also MIT) | `node_modules/@img/`; versions pinned in `package-lock.json`. Confirm LGPL obligations before distributing packaged builds |
| `sharp` transitive deps | `@img/colour` 1.1.0 (MIT); `detect-libc` 2.1.2 (Apache-2.0); `semver` 7.8.6 (ISC); `@emnapi/runtime` 1.11.3 (MIT, wasm only) | Transitive runtime dependencies of `sharp` | MIT / Apache-2.0 / ISC | `node_modules/`; versions pinned in `package-lock.json` |
| `qpdf` | 12.4.3 | Native PDF processing binaries, main process only (`linux-x64`, `win32-x64`) | Apache-2.0 | `resources/bin/qpdf/LICENSE.txt`, `resources/bin/qpdf/NOTICE.md`; https://github.com/qpdf/qpdf/releases/tag/v12.4.3 |
| `qpdf` bundled Linux libraries | — | `libgnutls`, `libnettle`, `libhogweed`, `libp11-kit`, `libtasn1`, `libidn2`, `libunistring`, `libffi`, `libjpeg` in `resources/bin/qpdf/linux-x64/lib` | Upstream licenses (several LGPL/GPL-family; not bundled in upstream zip) | Upstream projects; resolve distribution obligations before shipping Linux builds |
| Microsoft Visual C++ runtime | — | `vcruntime140*`, `msvcp140*`, `concrt140` DLLs in `resources/bin/qpdf/win32-x64/bin` | Microsoft redistributable terms | Bundled in upstream qpdf Windows zip; confirm redistribution terms before shipping Windows builds |
| `pdfcpu` | 0.16.4 | Native PDF tool (embedded-image & structural tasks), main process only (`linux-x64`, `win32-x64`) | Apache-2.0 | `resources/bin/pdfcpu/LICENSE.txt` (no upstream NOTICE); https://github.com/pdfcpu/pdfcpu/releases/tag/v0.16.4 |

When packaged (`electron-builder.yml`), `LICENSE.txt`, `NOTICE`, and `THIRD_PARTY_NOTICES.md` are copied to `resources/legal/`, the `qpdf`/`pdfcpu` license files to `resources/bin/<tool>/`, `sharp` and `@img/*` native bindings/libraries are unpacked to `resources/app.asar.unpacked/`, and the vendored PDF.js and Lucide licenses remain under `renderer/vendor/` inside the asar archive.

## Distribution & Copyleft Compliance

- **`libvips` (`LGPL-3.0-or-later` via `sharp`):** Prebuilt `libvips` binaries (`@img/sharp-libvips-*` 1.3.5 and `sharp` Windows native packages) are dynamically linked and unpacked outside `app.asar` (`resources/app.asar.unpacked/node_modules/@img/`) so users may replace or relink `libvips` in accordance with LGPL-3.0-or-later. Upstream source: https://github.com/libvips/libvips and https://github.com/lovell/sharp-libvips.
- **`qpdf` bundled Linux shared libraries (`resources/bin/qpdf/linux-x64/lib/`):** `qpdf` 12.4.3 dynamically loads `libqpdf.so.30` and its companion libraries (`libgnutls`, `libnettle`, `libhogweed`, `libp11-kit`, `libtasn1`, `libidn2`, `libunistring`, `libffi`, `libjpeg`) from the unpacked `lib/` directory via `LD_LIBRARY_PATH`, allowing end-user inspection or replacement of LGPL/GPL-family shared libraries. Upstream sources are hosted by their respective GNU/upstream projects and the official qpdf 12.4.3 release (`https://github.com/qpdf/qpdf/releases/tag/v12.4.3`).
- **Microsoft Visual C++ Redistributable (`resources/bin/qpdf/win32-x64/bin/`):** The Windows `qpdf` distribution includes Microsoft Visual C++ runtime DLLs (`vcruntime140*`, `msvcp140*`, `concrt140`) as shipped by the upstream `qpdf-12.4.3-msvc64.zip` release. Confirm Microsoft's current redistributable terms before public commercial distribution.

## `@cantoo/pdf-lib` notice

`@cantoo/pdf-lib` is a fork of `pdf-lib`. Upstream license text (MIT):

```text
MIT License

Copyright (c) 2019 Andrew Dillon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## About page typefaces

Fraunces and Bricolage Grotesque, both under the SIL Open Font License 1.1. Copyright notices and license text: `renderer/fonts/Fraunces-OFL.txt` and `renderer/fonts/BricolageGrotesque-OFL.txt`.

## Document font copyrights

The font files are unmodified upstream files; PDFs embed subsets of them.

- **TeX Gyre Heros, TeX Gyre Termes:** Copyright B. Jackowski and J. M. Nowacki (on behalf of TeX users groups). GUST Font License.
- **Inter:** Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)
- **Lato:** Copyright (c) 2010-2014 by tyPoland Lukasz Dziedzic (team@latofonts.com) with Reserved Font Name "Lato"
- **EB Garamond:** Copyright 2017 The EB Garamond Project Authors (https://github.com/octaviopardo/EBGaramond12)
- **Playfair Display:** Copyright 2017 The Playfair Display Project Authors (https://github.com/clauseggers/Playfair-Display), with Reserved Font Name "Playfair Display"
- **JetBrains Mono:** Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
- **OpenDyslexic:** Copyright (c) 2019-07-29, Abbie Gonzalez (https://abbiecod.es|support@abbiecod.es), with Reserved Font Name OpenDyslexic. Copyright (c) 12/2012 - 2019
- **Noto Sans Arabic:** Copyright 2022 The Noto Project Authors (https://github.com/notofonts/arabic)
- **Amiri:** Copyright 2010-2022 The Amiri Project Authors (https://github.com/aliftype/amiri).

## About page photograph

- **Halved oranges** (`renderer/assets/about/oranges.jpg`): photograph by Suzy Hazelwood via Pexels, used under the Pexels License.
