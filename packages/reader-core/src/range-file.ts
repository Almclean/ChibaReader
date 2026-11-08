// Streaming books (#76). foliate-js fetches a book URL whole and zip.js then reads it through a
// Blob. A RangeFile looks like that Blob (size, slice, arrayBuffer) but each read is an HTTP
// range request, so only the zip's directory and the sections actually opened leave the disk:
// memory no longer grows with the size of the book. Used whenever the server answers a range
// probe with 206 (the app's book:// protocol and the test harness both do).

export interface RangeStats {
  requests: number;
  bytes: number;
}

async function fetchRange(url: string, start: number, end: number, stats: RangeStats): Promise<ArrayBuffer> {
  if (end <= start) return new ArrayBuffer(0);
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const buf = await res.arrayBuffer();
  stats.requests++;
  stats.bytes += buf.byteLength;
  // A server that ignored the range sent everything: cut out the part that was asked for.
  return res.status === 206 ? buf : buf.slice(start, end);
}

class RangeSlice {
  constructor(
    private file: RangeFile,
    readonly start: number,
    readonly end: number,
  ) {}
  get size() {
    return this.end - this.start;
  }
  slice(start = 0, end = this.size) {
    return new RangeSlice(this.file, this.start + start, this.start + Math.min(end, this.size));
  }
  arrayBuffer() {
    return this.file.read(this.start, this.end);
  }
}

export class RangeFile {
  readonly type = "application/epub+zip";
  readonly stats: RangeStats = { requests: 0, bytes: 0 };
  private url: string;
  readonly size: number;
  readonly name: string;

  constructor(url: string, size: number, name: string) {
    this.url = url;
    this.size = size;
    this.name = name;
  }

  read(start: number, end: number) {
    return fetchRange(this.url, Math.max(0, start), Math.min(this.size, end), this.stats);
  }

  slice(start = 0, end = this.size) {
    const s = start < 0 ? Math.max(0, this.size + start) : Math.min(start, this.size);
    const e = end < 0 ? Math.max(0, this.size + end) : Math.min(end, this.size);
    return new RangeSlice(this, s, Math.max(s, e));
  }

  arrayBuffer() {
    return this.read(0, this.size);
  }
}

/** Probe a URL for range support. Returns a RangeFile, or null to fall back to a whole fetch. */
export async function openRangeFile(url: string): Promise<RangeFile | null> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Range: "bytes=0-3" } });
  } catch {
    return null;
  }
  const total = /\/(\d+)\s*$/.exec(res.headers.get("Content-Range") ?? "")?.[1];
  if (res.status !== 206 || !total) {
    // Don't leave a whole-file body unread in flight.
    res.body?.cancel().catch(() => {});
    return null;
  }
  await res.arrayBuffer();
  const name = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() ?? "book.epub");
  return new RangeFile(url, Number(total), name);
}
