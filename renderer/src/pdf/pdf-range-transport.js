// PDF.js custom range transport (public PDFDataRangeTransport API, pdfjs-dist 6.5.438) over main's opaque handle.
// It only calls `read(offset, length)`, which the engine binds to documents.readRange(id, ...): no path, no fs.
// PDF.js contract this relies on (checked in the pinned build): requestDataRange(begin, end) has an exclusive end and
// is answered by exactly ONE onDataRange(begin, chunk) holding the whole range; PDF.js routes it by `begin` alone.
import { PDFDataRangeTransport } from '../../vendor/pdfjs/build/pdf.mjs';

// Each IPC read stays well under main's limit (LIMITS.MAX_RANGE_BYTES, 4 MiB; shared/ is not importable here).
export const IPC_CHUNK = 1024 * 1024;

const bad = (code, detail) => new Error(`${code}: ${detail}`);

export class OpalRangeTransport extends PDFDataRangeTransport {
  #read;
  #onError;
  #closed = false;
  #epoch = 0; // abort() bumps it; a request from an older epoch is dropped instead of delivered
  #tails = new Map(); // begin -> last pending delivery, so equal-begin requests are answered in request order

  // `length` is the file size from main; `initialData` the first bytes (PDF.js starts from them, then asks for ranges).
  constructor(length, initialData, read, onError) {
    super(length, initialData, false);
    this.#read = read;
    this.#onError = onError;
  }

  requestDataRange(begin, end) {
    if (this.#closed) return;
    const epoch = this.#epoch;
    const stale = () => this.#closed || epoch !== this.#epoch;
    const read = this.#fetch(begin, end, stale);
    read.catch(() => {}); // handled below; avoids a spurious unhandled rejection while an earlier same-begin request finishes
    const done = (this.#tails.get(begin) ?? Promise.resolve()).then(() => read).then(
      (chunk) => {
        if (!chunk || stale()) return;
        // shortcut: PDF.js throws if the reader was cancelled on its own (it never tells the transport); dropping that is right.
        // Known limit: a cancelled reader's late bytes can reach a newer request with the same begin and another end.
        try { this.onDataRange(begin, chunk); } catch { /* reader gone */ }
      },
      (err) => { if (!stale()) this.#onError(err); },
    );
    this.#tails.set(begin, done);
    done.then(() => { if (this.#tails.get(begin) === done) this.#tails.delete(begin); });
  }

  async #fetch(begin, end, stale) {
    const last = Math.min(end, this.length);
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || begin >= last) {
      throw bad('INVALID_ARGUMENT', 'range is outside the document');
    }
    const total = last - begin;
    let out = null;
    let got = 0;
    while (got < total) {
      if (stale()) return null;
      const want = Math.min(IPC_CHUNK, total - got);
      const res = await this.#read(begin + got, want);
      if (stale()) return null;
      const bytes = res?.bytes;
      if (!(bytes instanceof Uint8Array) || res.offset !== begin + got || bytes.length === 0 || bytes.length > want) {
        throw bad('IO_ERROR', 'unexpected range response (file changed?)');
      }
      if (got === 0 && bytes.length === total) return bytes; // one chunk: ownership passes to PDF.js, no copy
      out ??= new Uint8Array(total);
      out.set(bytes, got);
      got += bytes.length;
    }
    return out;
  }

  // Called by PDF.js when it cancels everything (loading task destroy). Cancels pending requests; the transport stays usable.
  abort() {
    this.#epoch++;
    this.#tails.clear();
  }

  // Permanent: tab closed. Pending work is dropped and the callbacks released.
  close() {
    this.#closed = true;
    this.#tails.clear();
    this.#read = null;
    this.#onError = null;
  }
}
