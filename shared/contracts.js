// Shared IPC contract: channel names, limits, enums and payload validators.
// Pure and serialisable: no Electron or Node imports. Main imports it. The sandboxed preload cannot,
// so preload/preload.cjs mirrors the channel strings below; keep both in step (ARCHITECTURE.md).
//
// Typed by convention (shapes are plain JSON-compatible objects, except readRange bytes):
// @typedef {{ id: string, restoreKey: string, name: string, size: number, modified: number, pageCount: number|null, encrypted: boolean|null }} DocumentInfo
//   id is opaque and issued by main; name is a base name only; modified is epoch ms; null = not known yet.
//   restoreKey is an opaque token that names this file in main's session file; it grants nothing by itself.
//   There is deliberately no path field: the renderer never learns or supplies a filesystem path.
//   Opening a file this window already holds returns the existing id (one file, one tab, one handle).
// document:open      {}                                   -> { canceled: boolean, document?: DocumentInfo }
// document:info      { id }                               -> DocumentInfo
// document:readRange { id, offset, length }               -> { offset: number, bytes: Uint8Array, eof: boolean }
//   length is clamped to the file end; offset > file size rejects INVALID_ARGUMENT; offset == size gives empty bytes, eof true.
// document:save      { id, mode, suggestedName? }         -> { canceled: boolean, name?: string, includesEdits?: boolean }
//   includesEdits is true only when the written file carries Opal's own modifications. Until the processing task
//   exists main always writes a byte copy of the original, so it is false and the renderer must keep the tab dirty.
// document:reveal    { id }                               -> { revealed: true }
// document:rename    { id, name }                         -> { name }   renames the file on disk; never overwrites
//   Shows the registered document in the OS file manager. Takes a handle, never a path; NOT_FOUND if the file is gone.
// document:recent    { op, id?, key? }                    -> by op:
//   add   { id }  remember the registered document (name + path stay in main's recent file)  -> { saved: true }
//   list  {}      -> { items: [{ key, name, opened }] }   (opened = epoch ms; no path)
//   open  { key } -> { document: DocumentInfo }           (NOT_FOUND, and the entry is dropped, if the file is gone)
//   clear {}      -> { cleared: true }
// document:saveAttachment { id, name, bytes: Uint8Array } -> { canceled: boolean, name?: string }
//   Saves an embedded attachment (untrusted) through a native save dialog; the user picks the destination, `name` is only
//   the suggested base name. bytes is at most MAX_ATTACHMENT_BYTES. Main never opens or runs the file, and refuses the open original.
// document:saveText  { id, name, text: string }           -> { canceled: boolean, name?: string }
//   Saves renderer-built UTF-8 text (the annotations Markdown export) through a native save dialog with a .md/.txt filter and an
//   overwrite confirmation. `name` is only the suggested base name; text is at most MAX_TEXT_CHARS. Refuses the open original.
// document:close     { id }                               -> { closed: boolean }
// document:sessionSave { enabled, ids: string[] }         -> { saved: number }
//   ids = open documents in tab order. Main writes their paths to its own session file; enabled=false or no ids
//   deletes that file. The renderer sends enabled=true only when the user turned session restore on.
// document:restore   { keys: string[] }                   -> { results: [{ key, document?: DocumentInfo, error?: CODE }] }
//   keys are restoreKeys. Each is reopened through the normal open checks; a gone/moved/non-PDF path gives an error
//   code for that key only. Only keys main saved earlier can be opened; the renderer cannot supply a path.
// annotations:load   { id, source? }                      -> { documentKey: string, json: string|null }
//   documentKey is main's stable key for the file (a SHA-256 of its canonical path, hex; no path). json is the raw sidecar text
//   for that key from main's app-data folder, or null when none exists. Main never interprets the schema: the renderer
//   (features/annotations/annotation-repository.js) parses, validates and migrates it, so damaged data cannot fail the open.
//   source='previous' reads <key>.json.prev instead: the sidecar as it was before the last autosave, used only when the renderer found
//   the current file damaged (recovery). Same result shape; json is null when there is none.
// annotations:save   { id, json, backup? }                -> { saved: true }
//   Atomically replaces the sidecar for that handle's documentKey. json must be JSON text of at most MAX_SIDECAR_BYTES.
//   backup=true first copies the existing file to <key>.json.bak (used once, before overwriting data the renderer could not read);
//   otherwise the existing file is copied to <key>.json.prev first, so the last good sidecar survives a damaged or failed write.
// annotations:flushed { failed }                          -> { ok: true }   (reply to the main -> renderer event 'annotations:flush')
//   Sent by the renderer once every open document's pending annotation changes were written or failed; failed = documents that
//   could not be saved. Main asks before closing the window and waits at most a few seconds (main/ipc.js), so a hung renderer cannot block quit.
//   The renderer never names a sidecar path; the original PDF is never touched.
// document:exportAnnotated { id, json, suggestedName? }  -> { canceled: true } | { canceled: false, name, size, embedded, replaced, skipped, warnings: string[] }
//   Explicit "save a copy with annotations". json is annotation sidecar JSON text (annotation-repository.js `serialize`). Main shows a
//   native save dialog, refuses the open original as destination, embeds the supported records as standard PDF annotations in a
//   worker (main/workers/pdf-lib-worker.js) and writes the result atomically. The original and the sidecar are never modified.
//   embedded = annotations written, replaced = of those, earlier Opal copies (same /NM) swapped for the current record, skipped = records
//   not embedded (they stay in the sidecar), warnings = what was skipped or cannot be faithful (at most MAX_WARNINGS, short, no paths).
//   Errors: UNSUPPORTED_FILE (encrypted or unreadable PDF), LIMIT_EXCEEDED (source over MAX_EXPORT_BYTES), TIMEOUT, IO_ERROR.
// document:pageOperation { id, op, order?, pages?, direction?, size?, side?, cropBoxes?, rasters?, sourceId?, sourcePages?, insertAt?, suggestedName? }
//   -> { canceled: true } | { canceled: false, name, size, pageCount, pageMap, warnings: string[], document: DocumentInfo|null }
//   Explicit "save a page-edited copy" (features/organizer, docs/features/organizer.md). Main shows a native save dialog, refuses the open original
//   and any destination that already exists, has the worker (main/workers/pdf-lib-worker.js, task 'pages') build a NEW PDF from copied pages and
//   writes it atomically. The original and its annotation sidecar are never modified. Page numbers are 1-based SOURCE page numbers (the numbers the
//   Organizer selection and staged order use), never positions in the staged sequence.
//   op: reorder (`order` required), delete / duplicate (`pages` required), rotate (`pages` + `direction` cw|ccw), insertBlank (`pages` = exactly one
//   anchor page, `side` before|after, default after; `size` a4|letter|{ width, height } in points, default = the anchor page's size and rotation),
//   crop (`pages` + `cropBoxes` = one [x0, y0, x1, y1] in unrotated PDF points per page, same order; permanent crop adds `rasters` = one { page, width, height, bytes: PNG|JPEG }
//   of the crop rectangle per page, and those pages are replaced by the picture instead of getting a /CropBox),
//   insertPages (`sourceId` = registered source document handle, `sourcePages` = 1-based source page numbers, `insertAt` = 0-based destination index 0..pageCount).
//   `order` = the staged sequence (a permutation of 1..pageCount), applied exactly once before the operation; omitted = the file's own order.
//   pageMap[i] = { from, copy?, imported? } describes output page i + 1: from = source page number (0 = inserted blank or imported page), copy = a duplicate, imported = from sourceId.
//   document = the new file opened as a normal handle (the renderer switches the tab to it only after this success); null if it was saved but could not be
//   opened. The new file has its own annotation sidecar key, so annotations and Research notes of the original never attach to it (see organizer.md).
//   Errors: INVALID_ARGUMENT (order/pages do not fit the document, or every page would be deleted), FORBIDDEN (destination exists or is the original),
//   UNSUPPORTED_FILE (encrypted or unreadable PDF), LIMIT_EXCEEDED, TIMEOUT, IO_ERROR.
// document:merge { sources: [{ id, pages }], suggestedName? }
//   -> { canceled: true } | { canceled: false, name, size, pageCount, warnings: string[], document: DocumentInfo|null }
//   Merges 1..MAX_MERGE_INPUTS registered PDFs in order using copied pages (main/workers/pdf-lib-worker.js, task 'merge') into a new atomic file.
// document:split { id, outputs: [{ name, pages }] }
//   -> { canceled: true } | { canceled: false, jobId }
//   Splits a registered PDF into 1..MAX_SPLIT_OUTPUTS new files in a user-chosen folder, as one cancellable qpdf job (temp file + rename
//   per part). Progress events carry stage "done/total"; the result event carries summary { total, succeeded, failures: [{ name, error }] }.
//   job:cancel keeps the finished parts. Page numbers are 1-based. Encrypted PDFs are refused.
// document:extract { id, pages, suggestedName? }
//   -> { canceled: true } | { canceled: false, name, size, pageCount, warnings: string[], document: DocumentInfo|null }
//   Extracts 1-based `pages` from a registered PDF into a new atomic PDF via a native save dialog; the source document is preserved untouched.
// job:subscribe      { jobId }                            -> { subscribed: true }
// job:unsubscribe    { jobId }                            -> { unsubscribed: boolean }
// event job:event    JobEvent (see validateJobEvent)      main -> subscribed renderer only

import { DEFAULT_FONT, FONT_FAMILIES, fontName } from './fonts.js';

export const CHANNELS = Object.freeze({
  documentOpen: 'document:open',
  documentInfo: 'document:info',
  documentReadRange: 'document:readRange',
  documentSave: 'document:save',
  documentSaveAttachment: 'document:saveAttachment',
  documentSaveText: 'document:saveText',
  documentPickExportDir: 'document:pickExportDir',
  documentSaveExportedImage: 'document:saveExportedImage',
  documentClose: 'document:close',
  documentSessionSave: 'document:sessionSave',
  documentRestore: 'document:restore',
  documentReveal: 'document:reveal',
  documentRename: 'document:rename',
  documentRecent: 'document:recent',
  annotationsLoad: 'annotations:load',
  annotationsSave: 'annotations:save',
  annotationsFlushed: 'annotations:flushed',
  researchLoad: 'research:load',
  researchSave: 'research:save',
  overlaysLoad: 'overlays:load',
  overlaysSave: 'overlays:save',
  overlaysPickImage: 'overlays:pickImage',
  overlaysReadImage: 'overlays:readImage',
  overlaysSaveImageBytes: 'overlays:saveImageBytes',
  signaturesList: 'signatures:list',
  signaturesSave: 'signatures:save',
  signaturesRead: 'signatures:read',
  signaturesDelete: 'signatures:delete',
  documentExportAnnotated: 'document:exportAnnotated',
  documentExportOverlays: 'document:exportOverlays',
  documentWatermark: 'document:watermark',
  documentPageFurniture: 'document:pageFurniture',
  documentPageOperation: 'document:pageOperation',
  documentMerge: 'document:merge',
  documentSplit: 'document:split',
  documentExtract: 'document:extract',
  documentSaveMetadata: 'document:saveMetadata',
  documentSaveForm: 'document:saveForm',
  documentProtect: 'document:protect',
  documentDecrypt: 'document:decrypt',
  documentCompress: 'document:compress',
  documentInspectImages: 'document:inspectImages',
  documentOptimizeImages: 'document:optimizeImages',
  documentPrinters: 'document:printers',
  documentPrint: 'document:print',
  batchPickInputs: 'batch:pickInputs',
  batchAddInputs: 'batch:addInputs',
  batchPickOutputDir: 'batch:pickOutputDir',
  batchStart: 'batch:start',
  batchCancel: 'batch:cancel',
  batchCancelItem: 'batch:cancelItem',
  batchStatus: 'batch:status',
  batchRevealOutput: 'batch:revealOutput',
  jobSubscribe: 'job:subscribe',
  jobUnsubscribe: 'job:unsubscribe',
  jobCancel: 'job:cancel',
  compareText: 'compare:text',
  compareVisual: 'compare:visual',
  compareCancel: 'compare:cancel',
});
export const EVENTS = Object.freeze({ jobEvent: 'job:event', batchEvent: 'batch:event', annotationsFlush: 'annotations:flush' });

export const LIMITS = Object.freeze({
  ID_PATTERN: /^[A-Za-z0-9_-]{8,64}$/,
  MAX_RANGE_BYTES: 4 * 1024 * 1024,
  MAX_ATTACHMENT_BYTES: 64 * 1024 * 1024, // keep equal to MAX_BYTES in renderer/src/features/reader/attachments.js
  MAX_FILE_BYTES: 2 * 1024 * 1024 * 1024,
  MAX_TEXT_CHARS: 32 * 1024 * 1024, // text export payload (annotations Markdown)
  MAX_SIDECAR_BYTES: 32 * 1024 * 1024, // annotation sidecar JSON text; keep equal to MAX_SIDECAR_BYTES in renderer/src/models/annotation.js
  MAX_RESEARCH_SIDECAR_BYTES: 16 * 1024 * 1024, // research note sidecar JSON text; keep equal to MAX_RESEARCH_SIDECAR_BYTES in renderer/src/models/research-note.js
  MAX_OVERLAY_SIDECAR_BYTES: 16 * 1024 * 1024, // text overlay sidecar JSON text; keep equal to MAX_OVERLAY_SIDECAR_BYTES in renderer/src/models/overlay.js
  MAX_IMAGE_BYTES: 20 * 1024 * 1024, // PNG/JPEG overlay image size cap
  MAX_EXPORT_BYTES: 256 * 1024 * 1024, // source PDF size the annotation export will load into memory
  MAX_PAGES: 100000, // pages in one page-operation request
  MAX_OPEN_DOCUMENTS: 32,
  MAX_RECENT: 20,
  MAX_NAME_LENGTH: 255,
  MAX_STAGE_LENGTH: 64,
  MAX_MESSAGE_LENGTH: 500,
  MAX_WARNINGS: 50,
  MAX_JOB_SUBSCRIPTIONS: 32,
  // Process jobs (main/services/process-runner.js).
  MAX_ACTIVE_JOBS: 4,
  PROCESS_TIMEOUT_MS: 120 * 1000,
  MAX_PROCESS_TIMEOUT_MS: 10 * 60 * 1000,
  MAX_PROCESS_OUTPUT_BYTES: 1024 * 1024,
  MAX_PROCESS_ARGS: 512,
  MAX_PATH_LENGTH: 4096,
  MAX_MERGE_INPUTS: 64,
  MAX_SPLIT_OUTPUTS: 500,
  MAX_PAGE_RANGE_LENGTH: 256,
  MAX_METADATA_TEXT: 1000,
  MAX_FORM_FIELDS: 5000,
  MAX_FORM_VALUE_LENGTH: 50000,
  MAX_PASSWORD_LENGTH: 256,
  MAX_COMPARE_PAGES: 10000,
  MAX_COMPARE_TOTAL_CHARS: 32 * 1024 * 1024,
  MAX_COMPARE_RECORDS: 10000,
  MAX_COMPARE_DIM: 4096,
  MAX_COMPARE_PIXELS: 2048 * 2048,
  MAX_PRINT_PAGES: 500,
  MAX_PRINT_COPIES: 99,
  MAX_PRINT_IMAGE_BYTES: 32 * 1024 * 1024,
  MAX_PRINT_TOTAL_BYTES: 256 * 1024 * 1024,
  MAX_EXPORT_IMAGE_BYTES: 64 * 1024 * 1024,
  MAX_PRINTER_NAME_LENGTH: 256,
  MAX_IMAGE_SUMMARY_ITEMS: 200,
  MIN_IMAGE_QUALITY: 10,
  MAX_IMAGE_QUALITY: 100,
  MAX_IMAGE_DIMENSION: 10000,
  MAX_BATCH_INPUTS: 100,
  MAX_BATCH_CONCURRENCY: 4,
  MAX_ACTIVE_BATCHES: 4,
});

// The only operations main will run on the bundled binaries. The renderer never names a tool, flag or path;
// adapters (main/services/qpdf-service.js, pdfcpu-service.js) map each operation to a fixed argument shape.
export const TOOL_OPERATIONS = Object.freeze({
  qpdf: Object.freeze(['check', 'merge', 'split', 'extractPages', 'rotate', 'encrypt', 'decrypt', 'compress']),
  pdfcpu: Object.freeze(['listImages', 'extractImages', 'updateImage']),
});
export const ENCRYPTION_ALGORITHMS = Object.freeze(['aes-256', 'aes-128']);
export const COMPRESSION_PRESETS = Object.freeze(['light', 'balanced', 'strong', 'custom']);
export const OBJECT_STREAM_MODES = Object.freeze(['preserve', 'generate', 'disable']);
export const IMAGE_OPTIMIZATION_PRESETS = Object.freeze(['balanced', 'strong', 'custom']);
export const IMAGE_OUTPUT_FORMATS = Object.freeze(['preserve', 'jpeg', 'png']);
export const ROTATE_ANGLES = Object.freeze([90, 180, 270]);
export const PRINT_ORIENTATIONS = Object.freeze(['automatic', 'portrait', 'landscape']);
export const PRINT_COLORS = Object.freeze(['color', 'gray']);
export const EXPORT_IMAGE_FORMATS = Object.freeze(['png', 'jpeg']);

// save-as: write the document's current state to a chosen destination. copy: byte copy of the original.
export const SAVE_MODES = Object.freeze(['save-as', 'copy']);
export const PAGE_OPS = Object.freeze(['reorder', 'delete', 'duplicate', 'rotate', 'insertBlank', 'crop', 'insertPages']);
export const FORM_KINDS = Object.freeze(['text', 'checkbox', 'radio', 'select']);
export const RECENT_OPS = Object.freeze(['add', 'list', 'open', 'clear']);
export const JOB_EVENT_TYPES = Object.freeze(['progress', 'result', 'error']);
export const BATCH_OPERATIONS = Object.freeze(['compress', 'optimizeImages', 'watermark', 'pageFurniture', 'saveMetadata', 'rotate', 'protect', 'decrypt']);
export const BATCH_ITEM_STATES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export const BATCH_EVENT_TYPES = Object.freeze(['item', 'summary']);

// Errors cross IPC as message text "CODE: detail" (Electron drops custom properties).
export const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  IO_ERROR: 'IO_ERROR',
  UNSUPPORTED_FILE: 'UNSUPPORTED_FILE',
  UNSUPPORTED_PLATFORM: 'UNSUPPORTED_PLATFORM', // bundled binary missing for this OS/arch
  PROCESS_FAILED: 'PROCESS_FAILED', // binary ran and exited with an unexpected code
  TIMEOUT: 'TIMEOUT',
  CANCELLED: 'CANCELLED',
});

export class ContractError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

const bad = (detail) => { throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, detail); };

// Plain object with only the listed keys; anything else (arrays, class instances, extra fields) is rejected.
function record(v, keys, what) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) bad(`${what} must be an object`);
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) bad(`${what} must be a plain object`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) bad(`${what} has unexpected field "${k}"`);
  return v;
}

function str(v, max, what) {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) bad(`${what} must be a string of 1..${max} characters`);
  return v;
}

function id(v, what) {
  if (typeof v !== 'string' || !LIMITS.ID_PATTERN.test(v)) bad(`${what} is not a valid id`);
  return v;
}

function int(v, min, max, what) {
  if (!Number.isSafeInteger(v) || v < min || v > max) bad(`${what} must be an integer in ${min}..${max}`);
  return v;
}

// Array of valid ids, at most one session's worth; duplicates collapse.
function idList(v, what) {
  if (!Array.isArray(v) || v.length > LIMITS.MAX_OPEN_DOCUMENTS) bad(`${what} must be an array of at most ${LIMITS.MAX_OPEN_DOCUMENTS} ids`);
  return [...new Set(v.map((x) => id(x, what)))];
}

function oneOf(v, list, what) {
  if (!list.includes(v)) bad(`${what} must be one of: ${list.join(', ')}`);
  return v;
}

// A base name only: no separators or control characters, never "." or "..".
function fileName(v, what) {
  str(v, LIMITS.MAX_NAME_LENGTH, what);
  if (v === '.' || v === '..' || /[\\/\u0000-\u001f\u007f]/.test(v)) bad(`${what} must be a plain file name`);
  return v;
}

// Page selection for qpdf/pdfcpu: 1-based numbers, "a-b" ranges (a <= b) and commas only, e.g. "1-3,5".
// Their extra syntax (z, r1, odd/even, negation) is deliberately not accepted.
export function pageRange(v, what = 'pages') {
  const ok = typeof v === 'string' && v.length <= LIMITS.MAX_PAGE_RANGE_LENGTH
    && /^[1-9]\d{0,5}(-[1-9]\d{0,5})?(,[1-9]\d{0,5}(-[1-9]\d{0,5})?)*$/.test(v)
    && v.split(',').every((part) => { const [a, b = a] = part.split('-').map(Number); return a <= b; });
  if (!ok) bad(`${what} must look like "1-3,5"`);
  return v;
}

// Distinct 1-based page numbers (order matters). Whether they fit the real page count is checked against the document by the worker.
function pageNumbers(v, what, max = LIMITS.MAX_PAGES) {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) bad(`${what} must be an array of 1..${max} page numbers`);
  for (const n of v) int(n, 1, LIMITS.MAX_PAGES, what);
  if (new Set(v).size !== v.length) bad(`${what} must not repeat a page`);
  return [...v];
}

// Crop rectangle [x0, y0, x1, y1] in unrotated PDF points; non-zero width and height (>= 1 pt).
function cropRect(v) {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => Number.isFinite(n) && Math.abs(n) <= 57600)) {
    bad('cropBox must be four finite numbers in -57600..57600');
  }
  const [x0, y0, x1, y1] = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
  if (x1 - x0 < 1 || y1 - y0 < 1) bad('cropBox width and height must be at least 1 pt');
  return [x0, y0, x1, y1];
}

// One crop rectangle per page in `pages`, same order.
function cropRects(v, pages) {
  if (!Array.isArray(v) || v.length !== pages.length) bad('cropBoxes must hold one rectangle per cropped page');
  return v.map(cropRect);
}

// Permanent crop: one PNG or JPEG of the crop rectangle per cropped page, sized in PDF units. Same byte limits as printing.
function cropRasters(v, pages) {
  if (!Array.isArray(v) || v.length !== pages.length) bad('rasters must hold one image per cropped page');
  let total = 0;
  return v.map((r, i) => {
    record(r, ['page', 'width', 'height', 'bytes'], `rasters[${i}]`);
    const b = r.bytes;
    if (!(b instanceof Uint8Array) || b.byteLength < 8 || b.byteLength > LIMITS.MAX_PRINT_IMAGE_BYTES || !((b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8))) {
      bad(`rasters[${i}].bytes must be a PNG or JPEG of at most ${LIMITS.MAX_PRINT_IMAGE_BYTES} bytes`);
    }
    total += b.byteLength;
    if (total > LIMITS.MAX_PRINT_TOTAL_BYTES) throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'cropped page images exceed the size limit; crop fewer pages at once');
    if (!pages.includes(r.page)) bad(`rasters[${i}].page is not a cropped page`);
    for (const k of ['width', 'height']) if (!Number.isFinite(r[k]) || r[k] < 1 || r[k] > 57600) bad(`rasters[${i}].${k} must be in 1..57600`);
    return { page: r.page, width: r.width, height: r.height, bytes: b };
  });
}

// Blank-page size: a preset name or a point size within the PDF limit (14400 pt = 200 in).
function pageSize(v) {
  if (v === 'a4' || v === 'letter') return v;
  record(v, ['width', 'height'], 'size');
  for (const k of ['width', 'height']) if (!Number.isFinite(v[k]) || v[k] < 1 || v[k] > 14400) bad(`size.${k} must be a number in 1..14400`);
  return { width: v.width, height: v.height };
}

// Single-line password for qpdf @- stdin argument files (rejects CR/LF/NUL so it cannot split arguments).
function password(v, what) {
  str(v, LIMITS.MAX_PASSWORD_LENGTH, what);
  if (/[\r\n\u0000]/.test(v)) bad(`${what} cannot contain line breaks or null characters`);
  return v;
}

// Shared operation settings validators (reused by both standalone document:* channels and batch:start).
function validateWatermarkSettings(p, keys) {
  record(p, keys, 'payload');
  const num = (v, lo, hi, what) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${what} must be a number in ${lo}..${hi}`);
    return v;
  };
  const kind = oneOf(p.kind, ['text', 'image'], 'kind');
  const position = oneOf(p.position, ['Center', 'Top left', 'Top center', 'Top right', 'Bottom left', 'Bottom center', 'Bottom right', 'Custom'], 'position');
  const out = {
    kind,
    position,
    size: num(p.size, 1, 200, 'size'),
    rotation: num(p.rotation, -180, 180, 'rotation'),
    opacity: num(p.opacity, 0, 100, 'opacity'),
    repeat: Boolean(p.repeat),
  };
  if (kind === 'text') {
    out.text = str(p.text, 1000, 'text');
    if (!out.text.trim()) bad('text must not be blank');
    out.fontFamily = p.fontFamily !== undefined ? oneOf(fontName(p.fontFamily), FONT_FAMILIES, 'fontFamily') : DEFAULT_FONT;
    if (p.color !== undefined) {
      if (typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)) bad('color must be a #rrggbb hex color');
      out.color = p.color.toLowerCase();
    } else {
      out.color = '#26211d';
    }
  } else {
    out.assetId = id(p.assetId, 'assetId');
    out.mime = oneOf(p.mime, ['image/png', 'image/jpeg'], 'mime');
    out.orientation = p.orientation !== undefined ? int(p.orientation, 1, 8, 'orientation') : 1;
  }
  if (position === 'Custom') {
    out.customX = num(p.customX, 0, 100, 'customX');
    out.customY = num(p.customY, 0, 100, 'customY');
  }
  if (p.pages !== undefined) out.pages = pageNumbers(p.pages, 'pages');
  return out;
}

function validatePageFurnitureSettings(p, keys) {
  record(p, keys, 'payload');
  const num = (v, lo, hi, what) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${what} must be a number in ${lo}..${hi}`);
    return v;
  };
  const optStr = (v, max, what) => {
    if (v === undefined) return '';
    if (typeof v !== 'string' || v.length > max) bad(`${what} must be a string of 0..${max} characters`);
    return v;
  };
  const readSlots = (obj, label) => {
    record(obj, ['left', 'center', 'right'], label);
    return {
      left: optStr(obj.left, 500, `${label}.left`),
      center: optStr(obj.center, 500, `${label}.center`),
      right: optStr(obj.right, 500, `${label}.right`),
    };
  };
  const hasText = (s) => Boolean(s && (s.left.trim() || s.center.trim() || s.right.trim()));
  const slots = p.slots !== undefined ? readSlots(p.slots, 'slots') : undefined;
  const headerSlots = p.headerSlots !== undefined ? readSlots(p.headerSlots, 'headerSlots') : undefined;
  const footerSlots = p.footerSlots !== undefined ? readSlots(p.footerSlots, 'footerSlots') : undefined;
  if (!slots && !headerSlots && !footerSlots) bad('slots, headerSlots, or footerSlots is required');
  if (slots && p.where === undefined) bad('where is required when slots is provided');
  if (!hasText(slots) && !hasText(headerSlots) && !hasText(footerSlots)) {
    bad('at least one slot (left, center, or right) must be non-empty');
  }
  const color = p.color !== undefined ? p.color : '#26211d';
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) bad('color must be a #rrggbb hex color');
  const fallbackWhere = hasText(headerSlots) ? 'header' : 'footer';
  const out = {
    where: p.where !== undefined ? oneOf(p.where, ['header', 'footer'], 'where') : fallbackWhere,
    ...(slots && { slots }),
    ...(headerSlots && { headerSlots }),
    ...(footerSlots && { footerSlots }),
    marginX: num(p.marginX, 0, 200, 'marginX'),
    marginY: num(p.marginY, 0, 200, 'marginY'),
    fontFamily: p.fontFamily !== undefined ? oneOf(fontName(p.fontFamily), FONT_FAMILIES, 'fontFamily') : DEFAULT_FONT,
    fontStyle: p.fontStyle !== undefined ? oneOf(p.fontStyle, ['normal', 'bold', 'italic', 'boldItalic'], 'fontStyle') : 'normal',
    fontSize: num(p.fontSize ?? 10, 6, 72, 'fontSize'),
    color: color.toLowerCase(),
    numberFormat: p.numberFormat !== undefined ? oneOf(p.numberFormat, ['1', 'i', 'I', 'a'], 'numberFormat') : '1',
    startNumber: p.startNumber !== undefined ? int(p.startNumber, 0, 100000, 'startNumber') : 1,
    prefix: optStr(p.prefix, 64, 'prefix'),
    suffix: optStr(p.suffix, 64, 'suffix'),
    excludeFirstPage: Boolean(p.excludeFirstPage),
  };
  if (p.pages !== undefined) out.pages = pageNumbers(p.pages, 'pages');
  return out;
}

function validateMetadataUpdates(u) {
  const textKeys = ['title', 'author', 'subject', 'keywords'];
  const dateKeys = ['creationDate', 'modificationDate'];
  record(u, [...textKeys, ...dateKeys], 'updates');
  const updates = {};
  for (const k of textKeys) {
    if (u[k] === undefined) continue;
    if (typeof u[k] !== 'string' || u[k].length > LIMITS.MAX_METADATA_TEXT) bad(`updates.${k} must be a string of at most ${LIMITS.MAX_METADATA_TEXT} characters`);
    updates[k] = u[k];
  }
  for (const k of dateKeys) {
    if (u[k] === undefined) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(typeof u[k] === 'string' ? u[k].trim() : '');
    if (!m) bad(`updates.${k} must use YYYY-MM-DD or YYYY-MM-DD HH:mm`);
    const [, y, mo, d, hh = '00', mi = '00'] = m;
    const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi));
    if (dt.getUTCFullYear() !== +y || dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d || +hh > 23 || +mi > 59) {
      bad(`updates.${k} is not a valid calendar date`);
    }
    updates[k] = m[0];
  }
  if (Object.keys(updates).length === 0) bad('updates must include at least one metadata field');
  return updates;
}

function validateProtectSettings(p, keys) {
  record(p, keys, 'payload');
  const a = record(p.allow, ['print', 'copy', 'edit'], 'allow');
  for (const k of ['print', 'copy', 'edit']) if (typeof a[k] !== 'boolean') bad(`allow.${k} must be a boolean`);
  const out = {
    userPassword: password(p.userPassword, 'userPassword'),
    encryption: oneOf(p.encryption, ENCRYPTION_ALGORITHMS, 'encryption'),
    allow: { print: a.print, copy: a.copy, edit: a.edit },
  };
  if (p.currentPassword !== undefined) out.currentPassword = password(p.currentPassword, 'currentPassword');
  if (p.ownerPassword !== undefined) out.ownerPassword = password(p.ownerPassword, 'ownerPassword');
  return out;
}

function validateCompressSettings(p, keys) {
  record(p, keys, 'payload');
  const preset = oneOf(p.preset, COMPRESSION_PRESETS, 'preset');
  const out = { preset };
  if (preset === 'custom') {
    const o = record(p.options, ['compressStreams', 'recompressFlate', 'objectStreams', 'linearize', 'optimizeImages'], 'options');
    for (const k of ['compressStreams', 'recompressFlate', 'linearize', 'optimizeImages']) {
      if (typeof o[k] !== 'boolean') bad(`options.${k} must be a boolean`);
    }
    out.options = {
      compressStreams: o.compressStreams,
      recompressFlate: o.recompressFlate,
      objectStreams: oneOf(o.objectStreams, OBJECT_STREAM_MODES, 'options.objectStreams'),
      linearize: o.linearize,
      optimizeImages: o.optimizeImages,
    };
  } else if (p.options !== undefined) {
    bad('options is only allowed when preset is "custom"');
  }
  return out;
}

function validateOptimizeImagesSettings(p, keys) {
  record(p, keys, 'payload');
  const preset = oneOf(p.preset, IMAGE_OPTIMIZATION_PRESETS, 'preset');
  const out = { preset };
  if (preset === 'custom') {
    const o = record(p.options, ['maxDimension', 'quality', 'format'], 'options');
    const maxDimension = int(o.maxDimension, 0, LIMITS.MAX_IMAGE_DIMENSION, 'options.maxDimension');
    if (maxDimension !== 0 && maxDimension < 16) bad('options.maxDimension must be 0 (off) or at least 16');
    out.options = {
      maxDimension,
      quality: int(o.quality, LIMITS.MIN_IMAGE_QUALITY, LIMITS.MAX_IMAGE_QUALITY, 'options.quality'),
      format: oneOf(o.format, IMAGE_OUTPUT_FORMATS, 'options.format'),
    };
  } else if (p.options !== undefined) {
    bad('options is only allowed when preset is "custom"');
  }
  return out;
}

const BATCH_SETTINGS_VALIDATORS = Object.freeze({
  compress: (s) => validateCompressSettings(s, ['preset', 'options']),
  optimizeImages: (s) => validateOptimizeImagesSettings(s, ['preset', 'options']),
  watermark: (s) => validateWatermarkSettings(s, ['kind', 'text', 'fontFamily', 'color', 'assetId', 'mime', 'orientation', 'position', 'customX', 'customY', 'size', 'rotation', 'opacity', 'repeat', 'pages']),
  pageFurniture: (s) => validatePageFurnitureSettings(s, ['where', 'slots', 'headerSlots', 'footerSlots', 'marginX', 'marginY', 'fontFamily', 'fontStyle', 'fontSize', 'color', 'numberFormat', 'startNumber', 'prefix', 'suffix', 'excludeFirstPage', 'pages']),
  saveMetadata: (s) => { record(s, ['updates'], 'settings'); return { updates: validateMetadataUpdates(s.updates) }; },
  rotate: (s) => {
    record(s, ['angle', 'pages'], 'settings');
    const out = { angle: oneOf(s.angle, ROTATE_ANGLES, 'angle') };
    if (s.pages !== undefined) out.pages = pageRange(s.pages, 'pages');
    return out;
  },
  protect: (s) => validateProtectSettings(s, ['currentPassword', 'userPassword', 'ownerPassword', 'encryption', 'allow']),
  decrypt: (s) => { record(s, ['password'], 'settings'); return { password: password(s.password, 'password') }; },
});

// Each validator returns a fresh object holding only known, checked fields, so handlers never touch
// renderer-controlled objects. Main still has to clamp readRange to the real file size.
export const validators = Object.freeze({
  [CHANNELS.documentOpen]: (p) => { record(p, [], 'payload'); return {}; },
  [CHANNELS.documentInfo]: (p) => { record(p, ['id'], 'payload'); return { id: id(p.id, 'id') }; },
  [CHANNELS.documentClose]: (p) => { record(p, ['id'], 'payload'); return { id: id(p.id, 'id') }; },
  [CHANNELS.documentSessionSave]: (p) => {
    record(p, ['enabled', 'ids'], 'payload');
    if (typeof p.enabled !== 'boolean') bad('enabled must be a boolean');
    return { enabled: p.enabled, ids: idList(p.ids, 'ids') };
  },
  [CHANNELS.documentRestore]: (p) => { record(p, ['keys'], 'payload'); return { keys: idList(p.keys, 'keys') }; },
  [CHANNELS.documentReadRange]: (p) => {
    record(p, ['id', 'offset', 'length'], 'payload');
    const out = {
      id: id(p.id, 'id'),
      offset: int(p.offset, 0, Number.MAX_SAFE_INTEGER, 'offset'),
      length: int(p.length, 1, LIMITS.MAX_RANGE_BYTES, 'length'),
    };
    if (!Number.isSafeInteger(out.offset + out.length)) bad('offset + length is out of range');
    return out;
  },
  [CHANNELS.documentSave]: (p) => {
    record(p, ['id', 'mode', 'suggestedName'], 'payload');
    const out = { id: id(p.id, 'id'), mode: oneOf(p.mode, SAVE_MODES, 'mode') };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentReveal]: (p) => { record(p, ['id'], 'payload'); return { id: id(p.id, 'id') }; },
  [CHANNELS.documentRename]: (p) => { record(p, ['id', 'name'], 'payload'); return { id: id(p.id, 'id'), name: fileName(p.name, 'name') }; },
  [CHANNELS.documentRecent]: (p) => {
    record(p, ['op', 'id', 'key'], 'payload');
    const op = oneOf(p.op, RECENT_OPS, 'op');
    const want = { add: ['id'], open: ['key'], list: [], clear: [] }[op];
    for (const k of ['id', 'key']) if ((p[k] !== undefined) !== want.includes(k)) bad(`op "${op}" ${want.includes(k) ? 'needs' : 'does not take'} ${k}`);
    return { op, ...(want.includes('id') && { id: id(p.id, 'id') }), ...(want.includes('key') && { key: id(p.key, 'key') }) };
  },
  [CHANNELS.documentSaveAttachment]: (p) => {
    record(p, ['id', 'name', 'bytes'], 'payload');
    if (!(p.bytes instanceof Uint8Array) || p.bytes.length > LIMITS.MAX_ATTACHMENT_BYTES) bad(`bytes must be a Uint8Array of at most ${LIMITS.MAX_ATTACHMENT_BYTES} bytes`);
    return { id: id(p.id, 'id'), name: fileName(p.name, 'name'), bytes: p.bytes };
  },
  [CHANNELS.documentSaveText]: (p) => {
    record(p, ['id', 'name', 'text'], 'payload');
    if (typeof p.text !== 'string' || p.text.length === 0 || p.text.length > LIMITS.MAX_TEXT_CHARS) bad(`text must be a string of 1..${LIMITS.MAX_TEXT_CHARS} characters`);
    return { id: id(p.id, 'id'), name: fileName(p.name, 'name'), text: p.text };
  },
  [CHANNELS.annotationsLoad]: (p) => {
    record(p, ['id', 'source'], 'payload');
    return { id: id(p.id, 'id'), source: p.source === undefined ? 'current' : oneOf(p.source, ['previous'], 'source') };
  },
  [CHANNELS.annotationsFlushed]: (p) => { record(p, ['failed'], 'payload'); return { failed: int(p.failed, 0, LIMITS.MAX_OPEN_DOCUMENTS, 'failed') }; },
  [CHANNELS.annotationsSave]: (p) => {
    record(p, ['id', 'json', 'backup'], 'payload');
    if (typeof p.json !== 'string' || p.json.length === 0 || p.json.length > LIMITS.MAX_SIDECAR_BYTES) bad(`json must be a string of 1..${LIMITS.MAX_SIDECAR_BYTES} characters`);
    if (p.backup !== undefined && typeof p.backup !== 'boolean') bad('backup must be a boolean');
    return { id: id(p.id, 'id'), json: p.json, backup: p.backup === true };
  },
  [CHANNELS.researchLoad]: (p) => {
    record(p, ['id', 'source'], 'payload');
    return { id: id(p.id, 'id'), source: p.source === undefined ? 'current' : oneOf(p.source, ['previous'], 'source') };
  },
  [CHANNELS.researchSave]: (p) => {
    record(p, ['id', 'json', 'backup'], 'payload');
    if (typeof p.json !== 'string' || p.json.length === 0 || p.json.length > LIMITS.MAX_RESEARCH_SIDECAR_BYTES) bad(`json must be a string of 1..${LIMITS.MAX_RESEARCH_SIDECAR_BYTES} characters`);
    if (p.backup !== undefined && typeof p.backup !== 'boolean') bad('backup must be a boolean');
    return { id: id(p.id, 'id'), json: p.json, backup: p.backup === true };
  },
  [CHANNELS.documentExportAnnotated]: (p) => {
    record(p, ['id', 'json', 'suggestedName'], 'payload');
    if (typeof p.json !== 'string' || p.json.length === 0 || p.json.length > LIMITS.MAX_SIDECAR_BYTES) bad(`json must be a string of 1..${LIMITS.MAX_SIDECAR_BYTES} characters`);
    const out = { id: id(p.id, 'id'), json: p.json };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.overlaysLoad]: (p) => {
    record(p, ['id', 'source'], 'payload');
    return { id: id(p.id, 'id'), source: p.source === undefined ? 'current' : oneOf(p.source, ['previous'], 'source') };
  },
  [CHANNELS.overlaysSave]: (p) => {
    record(p, ['id', 'json', 'backup'], 'payload');
    if (typeof p.json !== 'string' || p.json.length === 0 || p.json.length > LIMITS.MAX_OVERLAY_SIDECAR_BYTES) bad(`json must be a string of 1..${LIMITS.MAX_OVERLAY_SIDECAR_BYTES} characters`);
    if (p.backup !== undefined && typeof p.backup !== 'boolean') bad('backup must be a boolean');
    return { id: id(p.id, 'id'), json: p.json, backup: p.backup === true };
  },
  [CHANNELS.overlaysPickImage]: (p) => {
    record(p, ['id'], 'payload');
    return { id: id(p.id, 'id') };
  },
  [CHANNELS.overlaysReadImage]: (p) => {
    record(p, ['id', 'assetId'], 'payload');
    return { id: id(p.id, 'id'), assetId: id(p.assetId, 'assetId') };
  },
  [CHANNELS.overlaysSaveImageBytes]: (p) => {
    record(p, ['id', 'bytes'], 'payload');
    if (!(p.bytes instanceof Uint8Array) || p.bytes.byteLength === 0 || p.bytes.byteLength > LIMITS.MAX_IMAGE_BYTES) {
      bad(`bytes must be a Uint8Array of 1..${LIMITS.MAX_IMAGE_BYTES} bytes`);
    }
    return { id: id(p.id, 'id'), bytes: p.bytes };
  },
  [CHANNELS.signaturesList]: (p) => {
    if (p !== undefined) record(p, [], 'payload');
    return {};
  },
  [CHANNELS.signaturesSave]: (p) => {
    record(p, ['bytes', 'label'], 'payload');
    if (!(p.bytes instanceof Uint8Array) || p.bytes.byteLength === 0 || p.bytes.byteLength > LIMITS.MAX_IMAGE_BYTES) {
      bad(`bytes must be a Uint8Array of 1..${LIMITS.MAX_IMAGE_BYTES} bytes`);
    }
    const label = p.label === undefined ? '' : typeof p.label === 'string' ? p.label.trim().slice(0, 80) : bad('label must be a string');
    return { bytes: p.bytes, label };
  },
  [CHANNELS.signaturesRead]: (p) => {
    record(p, ['sigId'], 'payload');
    return { sigId: id(p.sigId, 'sigId') };
  },
  [CHANNELS.signaturesDelete]: (p) => {
    record(p, ['sigId'], 'payload');
    return { sigId: id(p.sigId, 'sigId') };
  },
  [CHANNELS.documentExportOverlays]: (p) => {
    record(p, ['id', 'json', 'suggestedName'], 'payload');
    if (typeof p.json !== 'string' || p.json.length === 0 || p.json.length > LIMITS.MAX_OVERLAY_SIDECAR_BYTES) bad(`json must be a string of 1..${LIMITS.MAX_OVERLAY_SIDECAR_BYTES} characters`);
    const out = { id: id(p.id, 'id'), json: p.json };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentWatermark]: (p) => {
    const out = validateWatermarkSettings(p, ['id', 'kind', 'text', 'fontFamily', 'color', 'assetId', 'mime', 'orientation', 'position', 'customX', 'customY', 'size', 'rotation', 'opacity', 'repeat', 'pages', 'suggestedName']);
    out.id = id(p.id, 'id');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentPageFurniture]: (p) => {
    const out = validatePageFurnitureSettings(p, ['id', 'where', 'slots', 'headerSlots', 'footerSlots', 'marginX', 'marginY', 'fontFamily', 'fontStyle', 'fontSize', 'color', 'numberFormat', 'startNumber', 'prefix', 'suffix', 'excludeFirstPage', 'pages', 'suggestedName']);
    out.id = id(p.id, 'id');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentPageOperation]: (p) => {
    record(p, ['id', 'op', 'order', 'pages', 'direction', 'side', 'size', 'cropBoxes', 'rasters', 'sourceId', 'sourcePages', 'insertAt', 'suggestedName'], 'payload');
    const op = oneOf(p.op, PAGE_OPS, 'op');
    const want = { reorder: [], delete: ['pages'], duplicate: ['pages'], rotate: ['pages', 'direction'], insertBlank: ['pages', 'side', 'size'], crop: ['pages', 'cropBoxes', 'rasters'], insertPages: ['sourceId', 'sourcePages', 'insertAt'] }[op];
    const must = { reorder: ['order'], delete: ['pages'], duplicate: ['pages'], rotate: ['pages', 'direction'], insertBlank: ['pages'], crop: ['pages', 'cropBoxes'], insertPages: ['sourceId', 'sourcePages', 'insertAt'] }[op];
    for (const k of ['order', 'pages', 'direction', 'side', 'size', 'cropBoxes', 'rasters', 'sourceId', 'sourcePages', 'insertAt']) {
      if (p[k] === undefined ? must.includes(k) : k !== 'order' && !want.includes(k)) bad(`op "${op}" ${p[k] === undefined ? 'needs' : 'does not take'} ${k}`);
    }
    const out = { id: id(p.id, 'id'), op };
    if (p.order !== undefined) out.order = pageNumbers(p.order, 'order');
    if (p.pages !== undefined) out.pages = pageNumbers(p.pages, 'pages', op === 'insertBlank' ? 1 : LIMITS.MAX_PAGES);
    if (p.direction !== undefined) out.direction = oneOf(p.direction, ['cw', 'ccw'], 'direction');
    if (p.side !== undefined) out.side = oneOf(p.side, ['before', 'after'], 'side');
    if (p.size !== undefined) out.size = pageSize(p.size);
    if (p.cropBoxes !== undefined) out.cropBoxes = cropRects(p.cropBoxes, out.pages);
    if (p.rasters !== undefined) out.rasters = cropRasters(p.rasters, out.pages);
    if (p.sourceId !== undefined) out.sourceId = id(p.sourceId, 'sourceId');
    if (p.sourcePages !== undefined) out.sourcePages = pageNumbers(p.sourcePages, 'sourcePages');
    if (p.insertAt !== undefined) out.insertAt = int(p.insertAt, 0, LIMITS.MAX_PAGES, 'insertAt');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentMerge]: (p) => {
    record(p, ['sources', 'suggestedName'], 'payload');
    if (!Array.isArray(p.sources) || p.sources.length < 1 || p.sources.length > LIMITS.MAX_MERGE_INPUTS) {
      bad(`sources must be an array of 1..${LIMITS.MAX_MERGE_INPUTS} items`);
    }
    const sources = p.sources.map((s, i) => {
      record(s, ['id', 'pages'], `sources[${i}]`);
      return { id: id(s.id, `sources[${i}].id`), pages: pageNumbers(s.pages, `sources[${i}].pages`) };
    });
    const out = { sources };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentSplit]: (p) => {
    record(p, ['id', 'outputs'], 'payload');
    if (!Array.isArray(p.outputs) || p.outputs.length < 1 || p.outputs.length > LIMITS.MAX_SPLIT_OUTPUTS) {
      bad(`outputs must be an array of 1..${LIMITS.MAX_SPLIT_OUTPUTS} items`);
    }
    const outputs = p.outputs.map((o, i) => {
      record(o, ['name', 'pages'], `outputs[${i}]`);
      return { name: fileName(o.name, `outputs[${i}].name`), pages: pageNumbers(o.pages, `outputs[${i}].pages`) };
    });
    return { id: id(p.id, 'id'), outputs };
  },
  [CHANNELS.documentExtract]: (p) => {
    record(p, ['id', 'pages', 'suggestedName'], 'payload');
    const out = { id: id(p.id, 'id'), pages: pageNumbers(p.pages, 'pages') };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentSaveMetadata]: (p) => {
    record(p, ['id', 'updates', 'suggestedName'], 'payload');
    const out = { id: id(p.id, 'id'), updates: validateMetadataUpdates(p.updates) };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentSaveForm]: (p) => {
    record(p, ['id', 'fields', 'flatten', 'suggestedName'], 'payload');
    if (!Array.isArray(p.fields) || p.fields.length > LIMITS.MAX_FORM_FIELDS) {
      bad(`fields must be an array of at most ${LIMITS.MAX_FORM_FIELDS} items`);
    }
    const fields = p.fields.map((f, i) => {
      record(f, ['name', 'kind', 'value'], `fields[${i}]`);
      const name = str(f.name, 1000, `fields[${i}].name`);
      const kind = oneOf(f.kind, FORM_KINDS, `fields[${i}].kind`);
      let value = f.value;
      if (kind === 'checkbox') {
        if (typeof value !== 'boolean') bad(`fields[${i}].value must be a boolean`);
      } else if (kind === 'select' && Array.isArray(value)) {
        if (value.length > 200) bad(`fields[${i}].value has too many selections`);
        value = value.map((v, j) => (typeof v === 'string' && v.length <= LIMITS.MAX_FORM_VALUE_LENGTH
          ? v : bad(`fields[${i}].value[${j}] must be a valid string`)));
      } else {
        if (typeof value !== 'string' || value.length > LIMITS.MAX_FORM_VALUE_LENGTH) {
          bad(`fields[${i}].value must be a string of at most ${LIMITS.MAX_FORM_VALUE_LENGTH} characters`);
        }
      }
      return { name, kind, value };
    });
    const out = { id: id(p.id, 'id'), fields, flatten: Boolean(p.flatten) };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentProtect]: (p) => {
    const out = validateProtectSettings(p, ['id', 'currentPassword', 'userPassword', 'ownerPassword', 'encryption', 'allow', 'suggestedName']);
    out.id = id(p.id, 'id');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentDecrypt]: (p) => {
    record(p, ['id', 'password', 'suggestedName'], 'payload');
    const out = { id: id(p.id, 'id'), password: password(p.password, 'password') };
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentCompress]: (p) => {
    const out = validateCompressSettings(p, ['id', 'preset', 'options', 'suggestedName']);
    out.id = id(p.id, 'id');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentInspectImages]: (p) => {
    record(p, ['id'], 'payload');
    return { id: id(p.id, 'id') };
  },
  [CHANNELS.documentOptimizeImages]: (p) => {
    const out = validateOptimizeImagesSettings(p, ['id', 'preset', 'options', 'suggestedName']);
    out.id = id(p.id, 'id');
    if (p.suggestedName !== undefined) out.suggestedName = fileName(p.suggestedName, 'suggestedName');
    return out;
  },
  [CHANNELS.documentPrinters]: (p) => { record(p, [], 'payload'); return {}; },
  [CHANNELS.documentPickExportDir]: (p) => {
    record(p, ['id'], 'payload');
    return { id: id(p.id, 'id') };
  },
  [CHANNELS.documentSaveExportedImage]: (p) => {
    record(p, ['id', 'dirId', 'fileName', 'format', 'bytes'], 'payload');
    const format = oneOf(p.format, EXPORT_IMAGE_FORMATS, 'format');
    const name = fileName(p.fileName, 'fileName');
    const ext = name.toLowerCase().split('.').pop();
    if (format === 'png' && ext !== 'png') bad('fileName must end with .png');
    if (format === 'jpeg' && ext !== 'jpg' && ext !== 'jpeg') bad('fileName must end with .jpg or .jpeg');
    if (!(p.bytes instanceof Uint8Array) || p.bytes.byteLength < 8 || p.bytes.byteLength > LIMITS.MAX_EXPORT_IMAGE_BYTES) {
      bad(`bytes must be a Uint8Array of 8..${LIMITS.MAX_EXPORT_IMAGE_BYTES} bytes`);
    }
    const b = p.bytes;
    const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    const isJpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if ((format === 'png' && !isPng) || (format === 'jpeg' && !isJpeg)) bad(`bytes must be a valid ${format.toUpperCase()} image`);
    return { id: id(p.id, 'id'), dirId: id(p.dirId, 'dirId'), fileName: name, format, bytes: b };
  },
  [CHANNELS.documentPrint]: (p) => {
    record(p, ['id', 'pages', 'copies', 'orientation', 'color', 'printer'], 'payload');
    if (!Array.isArray(p.pages) || p.pages.length === 0 || p.pages.length > LIMITS.MAX_PRINT_PAGES) {
      bad(`pages must be an array of 1..${LIMITS.MAX_PRINT_PAGES} rendered pages`);
    }
    let totalBytes = 0;
    const pages = p.pages.map((item, idx) => {
      record(item, ['page', 'width', 'height', 'bytes'], `pages[${idx}]`);
      if (!(item.bytes instanceof Uint8Array) || item.bytes.byteLength < 8 || item.bytes.byteLength > LIMITS.MAX_PRINT_IMAGE_BYTES) {
        bad(`pages[${idx}].bytes must be a PNG Uint8Array of 8..${LIMITS.MAX_PRINT_IMAGE_BYTES} bytes`);
      }
      if (item.bytes[0] !== 0x89 || item.bytes[1] !== 0x50 || item.bytes[2] !== 0x4e || item.bytes[3] !== 0x47) {
        bad(`pages[${idx}].bytes must be a PNG image`);
      }
      totalBytes += item.bytes.byteLength;
      if (totalBytes > LIMITS.MAX_PRINT_TOTAL_BYTES) {
        throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'rendered print pages exceed size limit');
      }
      if (!Number.isFinite(item.width) || item.width < 1 || item.width > 14400) bad(`pages[${idx}].width must be in 1..14400`);
      if (!Number.isFinite(item.height) || item.height < 1 || item.height > 14400) bad(`pages[${idx}].height must be in 1..14400`);
      return { page: int(item.page, 1, LIMITS.MAX_PAGES, `pages[${idx}].page`), width: item.width, height: item.height, bytes: item.bytes };
    });
    const printer = str(p.printer, LIMITS.MAX_PRINTER_NAME_LENGTH, 'printer');
    if (/[\r\n\u0000]/.test(printer)) bad('printer cannot contain control characters');
    return {
      id: id(p.id, 'id'),
      pages,
      copies: int(p.copies, 1, LIMITS.MAX_PRINT_COPIES, 'copies'),
      orientation: oneOf(p.orientation, PRINT_ORIENTATIONS, 'orientation'),
      color: oneOf(p.color, PRINT_COLORS, 'color'),
      printer,
    };
  },
  [CHANNELS.batchPickInputs]: (p) => {
    if (p !== undefined) record(p, [], 'payload');
    return {};
  },
  [CHANNELS.batchAddInputs]: (p) => {
    record(p, ['paths'], 'payload');
    if (!Array.isArray(p.paths) || p.paths.length === 0 || p.paths.length > LIMITS.MAX_BATCH_INPUTS) {
      bad(`paths must be an array of 1..${LIMITS.MAX_BATCH_INPUTS} entries`);
    }
    const paths = p.paths.map((fp, i) => {
      const s = str(fp, LIMITS.MAX_PATH_LENGTH, `paths[${i}]`);
      if (s.includes('\u0000')) bad(`paths[${i}] contains null byte`);
      return s;
    });
    return { paths };
  },
  [CHANNELS.batchPickOutputDir]: (p) => {
    if (p !== undefined) record(p, [], 'payload');
    return {};
  },
  [CHANNELS.batchStart]: (p) => {
    record(p, ['op', 'items', 'settings', 'concurrency', 'outputSuffix', 'outDirId'], 'payload');
    const op = oneOf(p.op, BATCH_OPERATIONS, 'op');
    if (!Array.isArray(p.items) || p.items.length === 0 || p.items.length > LIMITS.MAX_BATCH_INPUTS) {
      bad(`items must be an array of 1..${LIMITS.MAX_BATCH_INPUTS} entries`);
    }
    const seen = new Set();
    const items = p.items.map((item, i) => {
      record(item, ['id'], `items[${i}]`);
      const itemId = id(item.id, `items[${i}].id`);
      if (seen.has(itemId)) bad(`items[${i}].id is duplicated`);
      seen.add(itemId);
      return { id: itemId };
    });
    const settings = BATCH_SETTINGS_VALIDATORS[op](p.settings);
    const out = {
      op,
      items,
      settings,
      concurrency: p.concurrency === undefined ? 1 : int(p.concurrency, 1, LIMITS.MAX_BATCH_CONCURRENCY, 'concurrency'),
    };
    if (p.outputSuffix !== undefined) {
      const suffix = str(p.outputSuffix, 64, 'outputSuffix');
      if (suffix === '.' || suffix === '..' || /[\\/\u0000-\u001f\u007f<>:"|?*]/.test(suffix)) {
        bad('outputSuffix must be a safe filename fragment');
      }
      out.outputSuffix = suffix;
    }
    if (p.outDirId !== undefined) out.outDirId = id(p.outDirId, 'outDirId');
    return out;
  },
  [CHANNELS.batchCancel]: (p) => { record(p, ['batchId'], 'payload'); return { batchId: id(p.batchId, 'batchId') }; },
  [CHANNELS.batchCancelItem]: (p) => {
    record(p, ['batchId', 'itemId'], 'payload');
    return { batchId: id(p.batchId, 'batchId'), itemId: id(p.itemId, 'itemId') };
  },
  [CHANNELS.batchStatus]: (p) => { record(p, ['batchId'], 'payload'); return { batchId: id(p.batchId, 'batchId') }; },
  [CHANNELS.batchRevealOutput]: (p) => { record(p, ['batchId'], 'payload'); return { batchId: id(p.batchId, 'batchId') }; },
  [CHANNELS.jobSubscribe]: (p) => { record(p, ['jobId'], 'payload'); return { jobId: id(p.jobId, 'jobId') }; },
  [CHANNELS.jobUnsubscribe]: (p) => { record(p, ['jobId'], 'payload'); return { jobId: id(p.jobId, 'jobId') }; },
  [CHANNELS.jobCancel]: (p) => { record(p, ['jobId'], 'payload'); return { jobId: id(p.jobId, 'jobId') }; },
  [CHANNELS.compareText]: (p) => {
    record(p, ['compareId', 'oldPages', 'newPages', 'options'], 'payload');
    const compareId = id(p.compareId, 'compareId');
    let total = 0;
    const pages = (arr, what) => {
      if (!Array.isArray(arr) || arr.length > LIMITS.MAX_COMPARE_PAGES) bad(`${what} must be an array of at most ${LIMITS.MAX_COMPARE_PAGES} pages`);
      return arr.map((s, i) => {
        if (typeof s !== 'string') bad(`${what}[${i}] must be a string`);
        total += s.length;
        if (total > LIMITS.MAX_COMPARE_TOTAL_CHARS) bad('comparison text exceeds maximum allowed size');
        return s;
      });
    };
    const oldPages = pages(p.oldPages, 'oldPages');
    const newPages = pages(p.newPages, 'newPages');
    const opts = { ignoreWhitespace: false, contextChars: 60, maxRecords: 2000 };
    if (p.options !== undefined) {
      const o = record(p.options, ['ignoreWhitespace', 'contextChars', 'maxRecords'], 'options');
      if (o.ignoreWhitespace !== undefined) {
        if (typeof o.ignoreWhitespace !== 'boolean') bad('options.ignoreWhitespace must be a boolean');
        opts.ignoreWhitespace = o.ignoreWhitespace;
      }
      if (o.contextChars !== undefined) opts.contextChars = int(o.contextChars, 0, 300, 'options.contextChars');
      if (o.maxRecords !== undefined) opts.maxRecords = int(o.maxRecords, 1, LIMITS.MAX_COMPARE_RECORDS, 'options.maxRecords');
    }
    return { compareId, oldPages, newPages, options: opts };
  },
  [CHANNELS.compareVisual]: (p) => {
    record(p, ['compareId', 'width', 'height', 'oldRgba', 'newRgba', 'options'], 'payload');
    const compareId = id(p.compareId, 'compareId');
    const width = int(p.width, 1, LIMITS.MAX_COMPARE_DIM, 'width');
    const height = int(p.height, 1, LIMITS.MAX_COMPARE_DIM, 'height');
    if (width * height > LIMITS.MAX_COMPARE_PIXELS) bad(`page pixel area exceeds maximum (${LIMITS.MAX_COMPARE_PIXELS})`);
    const expectedLen = width * height * 4;
    const rgba = (buf, what) => {
      if (!(buf instanceof Uint8Array || buf instanceof Uint8ClampedArray) || buf.length !== expectedLen) {
        bad(`${what} must be a Uint8Array/Uint8ClampedArray of length ${expectedLen}`);
      }
      return buf;
    };
    const oldRgba = rgba(p.oldRgba, 'oldRgba');
    const newRgba = rgba(p.newRgba, 'newRgba');
    const opts = { threshold: 0.1, includeAA: false, alpha: 0.1, includeMask: true, minRegionPixels: 4, maxRegions: 100 };
    if (p.options !== undefined) {
      const o = record(p.options, ['threshold', 'includeAA', 'alpha', 'includeMask', 'minRegionPixels', 'maxRegions'], 'options');
      if (o.threshold !== undefined) {
        if (!Number.isFinite(o.threshold) || o.threshold < 0 || o.threshold > 1) bad('options.threshold must be in 0..1');
        opts.threshold = o.threshold;
      }
      if (o.includeAA !== undefined) {
        if (typeof o.includeAA !== 'boolean') bad('options.includeAA must be a boolean');
        opts.includeAA = o.includeAA;
      }
      if (o.alpha !== undefined) {
        if (!Number.isFinite(o.alpha) || o.alpha < 0 || o.alpha > 1) bad('options.alpha must be in 0..1');
        opts.alpha = o.alpha;
      }
      if (o.includeMask !== undefined) {
        if (typeof o.includeMask !== 'boolean') bad('options.includeMask must be a boolean');
        opts.includeMask = o.includeMask;
      }
      if (o.minRegionPixels !== undefined) opts.minRegionPixels = int(o.minRegionPixels, 1, 10000, 'options.minRegionPixels');
      if (o.maxRegions !== undefined) opts.maxRegions = int(o.maxRegions, 1, 1000, 'options.maxRegions');
    }
    return { compareId, width, height, oldRgba, newRgba, options: opts };
  },
  [CHANNELS.compareCancel]: (p) => { record(p, ['compareId'], 'payload'); return { compareId: id(p.compareId, 'compareId') }; },
});

function validateBatchSummary(s) {
  record(s, ['total', 'queued', 'running', 'succeeded', 'failed', 'cancelled'], 'summary');
  return {
    total: int(s.total, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.total'),
    queued: int(s.queued, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.queued'),
    running: int(s.running, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.running'),
    succeeded: int(s.succeeded, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.succeeded'),
    failed: int(s.failed, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.failed'),
    cancelled: int(s.cancelled, 0, LIMITS.MAX_BATCH_INPUTS, 'summary.cancelled'),
  };
}

// Outbound batch events checked in main before sending to the owning renderer.
export function validateBatchEvent(e) {
  const type = oneOf(e?.type, BATCH_EVENT_TYPES, 'type');
  if (type === 'summary') {
    record(e, ['batchId', 'type', 'status', 'summary'], 'event');
    return {
      batchId: id(e.batchId, 'batchId'),
      type,
      status: oneOf(e.status, ['running', 'completed', 'cancelled'], 'status'),
      summary: validateBatchSummary(e.summary),
    };
  }
  record(e, ['batchId', 'type', 'item', 'summary'], 'event');
  const item = record(e.item, ['itemId', 'inputId', 'name', 'status', 'fraction', 'stage', 'output', 'warnings', 'error'], 'item');
  if (!Number.isFinite(item.fraction) || item.fraction < 0 || item.fraction > 1) bad('item.fraction must be in 0..1');
  const outItem = {
    itemId: id(item.itemId, 'item.itemId'),
    inputId: id(item.inputId, 'item.inputId'),
    name: fileName(item.name, 'item.name'),
    status: oneOf(item.status, BATCH_ITEM_STATES, 'item.status'),
    fraction: item.fraction,
    stage: str(item.stage, LIMITS.MAX_STAGE_LENGTH, 'item.stage'),
    output: null,
    warnings: [],
    error: null,
  };
  if (item.output !== null && item.output !== undefined) {
    record(item.output, ['name', 'size'], 'item.output');
    outItem.output = { name: fileName(item.output.name, 'item.output.name'), size: int(item.output.size, 0, Number.MAX_SAFE_INTEGER, 'item.output.size') };
  }
  if (item.warnings !== undefined) {
    if (!Array.isArray(item.warnings) || item.warnings.length > LIMITS.MAX_WARNINGS) bad(`item.warnings must be an array of at most ${LIMITS.MAX_WARNINGS}`);
    outItem.warnings = item.warnings.map((w) => str(w, LIMITS.MAX_MESSAGE_LENGTH, 'warning'));
  }
  if (item.error !== null && item.error !== undefined) {
    record(item.error, ['code', 'message'], 'item.error');
    if (typeof item.error.code !== 'string' || !/^[A-Z][A-Z_]{0,63}$/.test(item.error.code)) bad('item.error.code must be UPPER_SNAKE_CASE');
    outItem.error = { code: item.error.code, message: str(item.error.message, LIMITS.MAX_MESSAGE_LENGTH, 'item.error.message') };
  }
  return { batchId: id(e.batchId, 'batchId'), type, item: outItem, summary: validateBatchSummary(e.summary) };
}

// Outbound events are checked in main before they are sent, so the renderer only sees well-formed ones.
//   progress { jobId, type, fraction: 0..1, stage }
//   result   { jobId, type, output: { name, size } | null, warnings: string[] }  (warnings = unsupported features)
//   error    { jobId, type, error: { code: UPPER_SNAKE, message } }
// result and error are terminal: main drops the subscription after sending them. A subscriber that arrives after
// the terminal event still receives it (main keeps the latest few).
// Process jobs add error codes UNSUPPORTED_PLATFORM, PROCESS_FAILED, TIMEOUT, CANCELLED; messages never hold absolute paths.
export function validateJobEvent(e) {
  const type = oneOf(e?.type, JOB_EVENT_TYPES, 'type');
  if (type === 'progress') {
    record(e, ['jobId', 'type', 'fraction', 'stage'], 'event');
    if (!Number.isFinite(e.fraction) || e.fraction < 0 || e.fraction > 1) bad('fraction must be a number in 0..1');
    return { jobId: id(e.jobId, 'jobId'), type, fraction: e.fraction, stage: str(e.stage, LIMITS.MAX_STAGE_LENGTH, 'stage') };
  }
  if (type === 'result') {
    record(e, ['jobId', 'type', 'output', 'warnings', 'summary'], 'event');
    if (!Array.isArray(e.warnings) || e.warnings.length > LIMITS.MAX_WARNINGS) bad(`warnings must be an array of at most ${LIMITS.MAX_WARNINGS}`);
    const out = { jobId: id(e.jobId, 'jobId'), type, output: null, warnings: e.warnings.map((w) => str(w, LIMITS.MAX_MESSAGE_LENGTH, 'warning')) };
    if (e.output !== null) {
      record(e.output, ['name', 'size'], 'output');
      out.output = { name: fileName(e.output.name, 'output.name'), size: int(e.output.size, 0, Number.MAX_SAFE_INTEGER, 'output.size') };
    }
    if (e.summary !== undefined) { // multi-output jobs (split): how many parts were written and which failed
      const m = e.summary;
      record(m, ['total', 'succeeded', 'failures'], 'event.summary');
      if (!Array.isArray(m.failures) || m.failures.length > LIMITS.MAX_SPLIT_OUTPUTS) bad('event.summary.failures is invalid');
      out.summary = {
        total: int(m.total, 1, LIMITS.MAX_SPLIT_OUTPUTS, 'event.summary.total'),
        succeeded: int(m.succeeded, 0, LIMITS.MAX_SPLIT_OUTPUTS, 'event.summary.succeeded'),
        failures: m.failures.map((x) => ({ name: str(x.name, LIMITS.MAX_NAME_LENGTH, 'failure.name'), error: str(x.error, LIMITS.MAX_MESSAGE_LENGTH, 'failure.error') })),
      };
    }
    return out;
  }
  record(e, ['jobId', 'type', 'error'], 'event');
  record(e.error, ['code', 'message'], 'error');
  if (typeof e.error.code !== 'string' || !/^[A-Z][A-Z_]{0,63}$/.test(e.error.code)) bad('error.code must be UPPER_SNAKE_CASE');
  return { jobId: id(e.jobId, 'jobId'), type, error: { code: e.error.code, message: str(e.error.message, LIMITS.MAX_MESSAGE_LENGTH, 'error.message') } };
}
