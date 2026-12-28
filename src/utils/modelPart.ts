// src/utils/modelPart.ts
// The part of the villa's model already received, kept on this device while the download runs, so that a page closed
// or refreshed halfway continues where it stopped (owner, 2026-12-28: an iPhone on a slow link started the 25 MB
// again from zero about ten times in a row).
//
// ⚠️ INDEXEDDB, NOT THE MODEL'S OWN CACHE (utils/modelCache): Cache Storage exists only on a secure address, so a
// tablet opening the villa's system over plain http would never resume. IndexedDB is there on every address, inside
// the villa's system too, needs no service worker, and adds a piece without rewriting the ones before it.
//
// ⚠️ ONE VERSION, NEVER TWO: a part is kept under the model's full address, its version stamp included, and is only
// ever read back for that same address. fetchProgress checks the other half: that the server still holds that version.
//
// It is the villa's floor plan, as the whole model is: gone when a session ends (purgeModelCache), and nothing more
// is written until someone signs in, though the download itself may still be running.

import { devLog } from "./devLog";

/** Where parts are kept. `add` writes the bytes found at `offset`; `clear` empties it. May reject. */
export interface PartStore {
  /** Resolves once the store answers at all. */
  ready(): Promise<unknown>;
  /** What is kept of `key`, as [offset, bytes], in the order of the offsets; every other key's is deleted. */
  read(key: string): Promise<Array<[number, ArrayBuffer]>>;
  add(key: string, offset: number, bytes: Uint8Array): Promise<void>;
  clear(): Promise<void>;
}

/** A download's bytes so far: `bytes` is the whole file's room, `length` how much of it has come. */
export interface ModelPart {
  readonly bytes: Uint8Array;
  length: number;
  /** More came: written behind the download, never waited for. */
  grew(): void;
  /** Start from zero, on this device too. */
  forget(): Promise<void>;
}

/** Written after this much, or this long, whichever comes first: a fast link writes few large pieces, a slow one
 *  loses at most about half a second. */
export const PART_BYTES = 1 << 20;
export const PART_MS = 500;
/** A store that does not answer (seen in Safari at a page's start) never holds the villa back longer than this. */
export const STORE_ANSWER_MS = 2000;
/** Once it answers, reading back what is kept (up to the whole model, in many small pieces) may take longer: it is
 *  still far shorter than downloading it again. */
const STORE_READ_MS = 15_000;

let signedOut = false;
/** Goes up at each sign-out: a download running across one has nothing on the device any more. */
let era = 0;

const within = <T>(p: Promise<T>, otherwise: T, ms = STORE_ANSWER_MS): Promise<T> => new Promise((resolve) => {
  const timer = setTimeout(() => { devLog(`[modelPart] the device's store did not answer within ${ms}ms`); resolve(otherwise); }, ms);
  p.then((v) => resolve(v), () => resolve(otherwise)).finally(() => clearTimeout(timer));
});

/** The part of the `size` bytes at `key` this device holds (none: length 0). Never throws. */
export async function openPart(key: string, size: number, store: PartStore = deviceParts): Promise<ModelPart> {
  const bytes = new Uint8Array(size);
  let mine = era;
  let length = 0;
  const answers = await within(store.ready().then(() => true), false);
  const kept = answers ? await within(store.read(key), [], STORE_READ_MS) : [];
  for (const [offset, piece] of kept) {
    // A gap (a write that never landed) ends what can be used; an overlap is two pages having downloaded at once.
    if (offset > length || offset + piece.byteLength > size) break;
    if (offset + piece.byteLength <= length) continue;
    bytes.set(new Uint8Array(piece), offset);
    length = offset + piece.byteLength;
  }
  let written = length;
  let writtenAt = Date.now();
  /** The write under way: one at a time, so a slow device never queues copies of the model in memory. */
  let writing: Promise<void> | null = null;
  let refused = false;
  const part: ModelPart = {
    bytes,
    length,
    grew() {
      if (writing || refused || signedOut) return;
      if (mine !== era) { mine = era; written = 0; }
      const now = Date.now();
      if (part.length - written < PART_BYTES && now - writtenAt < PART_MS) return;
      const from = written;
      written = part.length;
      writtenAt = now;
      writing = store.add(key, from, bytes.slice(from, written))
        .catch(() => { refused = true; })      // no room: this download goes on, unkept
        .finally(() => { writing = null; });
    },
    async forget() {
      part.length = written = 0;
      await within(Promise.resolve(writing).then(() => store.clear()), undefined);
    },
  };
  return part;
}

/** A session ended: what was kept goes, and nothing is kept until partsAllowed(). Never throws. */
export async function purgeParts(store: PartStore = deviceParts): Promise<void> {
  signedOut = true;
  era++;
  await within(store.clear(), undefined);
}

/** Someone signed in: a running download may be kept again. */
export function partsAllowed(): void {
  signedOut = false;
}

// ── This device's store ──────────────────────────────────────────────────────

const DB = "villa-kiosk-model-part";
const TABLE = "pieces";

let opened: Promise<IDBDatabase> | null = null;
const db = (): Promise<IDBDatabase> => (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open(DB, 1);
  req.onupgradeneeded = () => { req.result.createObjectStore(TABLE); };
  req.onsuccess = () => {
    // The browser may close it (storage cleared, a long sleep): the next use opens it again.
    req.result.onclose = () => { opened = null; };
    resolve(req.result);
  };
  req.onerror = () => reject(req.error);
}).catch((e) => { opened = null; throw e; }));

/** One transaction; resolves once it is on the device. */
async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const open = await db();
  let tx: IDBTransaction;
  // Safari can drop the connection without a word: the next use opens it again.
  try { tx = open.transaction(TABLE, mode); } catch (e) { opened = null; throw e; }
  return new Promise<T>((resolve, reject) => {
    const req = work(tx.objectStore(TABLE));
    tx.oncomplete = () => resolve(req ? req.result : undefined as T);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

/** Every piece of one key: [key] sorts before [key, any number], and [key, []] after all of them. */
const piecesOf = (key: string) => IDBKeyRange.bound([key], [key, []]);

const deviceParts: PartStore = {
  ready: db,
  async read(key) {
    await run("readwrite", (t) => {
      t.delete(IDBKeyRange.upperBound([key], true));
      t.delete(IDBKeyRange.lowerBound([key, []], true));
    });
    const offsets = await run("readonly", (t) => t.getAllKeys(piecesOf(key)));
    if (!offsets.length) return [];
    const pieces = await run<ArrayBuffer[]>("readonly", (t) => t.getAll(piecesOf(key)));
    return pieces.map((p, i) => [(offsets[i] as [string, number])[1], p]);
  },
  add: async (key, offset, bytes) => { await run("readwrite", (t) => t.put(bytes.buffer, [key, offset])); },
  clear: () => run("readwrite", (t) => { t.clear(); }),
};
