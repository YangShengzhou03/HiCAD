/* Minimal OLE2 / Compound File Binary reader (read-only).
 *
 * OrCAD Capture .DSN files (and Altium .SchDoc, Excel .xls, ...) are compound documents:
 * a FAT for >=4096-byte streams, a mini FAT for the small ones, and a directory tree of
 * storages (folders) and streams (files). Only what a reader needs is implemented. */

export interface CompoundFile {
  /** stream path inside the document, e.g. "Pages\\11 LED" */
  streams: Map<string, Buffer>;
  /** storage path -> child names */
  storages: Map<string, string[]>;
}

const MAGIC = 'd0cf11e0a1b11ae1';

function isCompoundFile(buf: Buffer): boolean {
  return buf.length >= 512 && buf.subarray(0, 8).toString('hex') === MAGIC;
}

export function readCompoundFile(buf: Buffer): CompoundFile {
  if (!isCompoundFile(buf)) throw new Error('不是 OLE 复合文档');
  const sectorSize = 1 << buf.readUInt16LE(30);
  const miniSectorSize = 1 << buf.readUInt16LE(32);
  const fatSectorCount = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const miniFatSectorCount = buf.readUInt32LE(64);
  const firstDifatSector = buf.readUInt32LE(68);
  const difatSectorCount = buf.readUInt32LE(72);

  const sectorOffset = (sector: number): number => 512 + sector * sectorSize;
  const sectorData = (sector: number): Buffer => buf.subarray(sectorOffset(sector), sectorOffset(sector) + sectorSize);

  /* --- DIFAT -> FAT sector list --- */
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const sec = buf.readUInt32LE(76 + i * 4);
    if (sec === 0xffffffff || sec === 0xfffffffe) continue;
    fatSectors.push(sec);
  }
  let difat = firstDifatSector;
  for (let n = 0; n < difatSectorCount && difat !== 0xfffffffe && difat !== 0xffffffff; n++) {
    const data = sectorData(difat);
    const perSector = sectorSize / 4 - 1;
    for (let i = 0; i < perSector; i++) {
      const sec = data.readUInt32LE(i * 4);
      if (sec === 0xffffffff || sec === 0xfffffffe) continue;
      fatSectors.push(sec);
    }
    difat = data.readUInt32LE(sectorSize - 4);
  }

  /* --- FAT --- */
  const fat: number[] = [];
  for (const sec of fatSectors.slice(0, Math.max(fatSectorCount, fatSectors.length))) {
    const data = sectorData(sec);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(data.readUInt32LE(i * 4));
  }

  const chain = (start: number): number[] => {
    const out: number[] = [];
    let s = start, guard = 0;
    while (s !== 0xfffffffe && s !== 0xffffffff && s < fat.length && guard++ < 1_000_000) {
      out.push(s);
      s = fat[s];
    }
    return out;
  };
  const readChain = (start: number): Buffer => Buffer.concat(chain(start).map(sectorData));

  /* --- mini FAT --- */
  const miniFatData = readChain(firstMiniFatSector);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatData.length && i / 4 < Math.max(1, miniFatSectorCount) * (sectorSize / 4); i += 4) {
    miniFat.push(miniFatData.readUInt32LE(i));
  }
  const miniChain = (start: number): number[] => {
    const out: number[] = [];
    let s = start, guard = 0;
    while (s !== 0xfffffffe && s !== 0xffffffff && s < miniFat.length && guard++ < 1_000_000) {
      out.push(s);
      s = miniFat[s];
    }
    return out;
  };

  /* --- directory --- */
  const dirData = readChain(firstDirSector);
  interface Entry { name: string; type: number; left: number; child: number; right: number; start: number; size: number }
  const entries: Entry[] = [];
  for (let i = 0; i * 128 + 128 <= dirData.length; i++) {
    const o = i * 128;
    const nameLen = dirData.readUInt16LE(o + 64);
    const name = nameLen > 2 ? dirData.subarray(o, o + nameLen - 2).toString('utf16le') : '';
    entries.push({
      name,
      type: dirData.readUInt8(o + 66),
      left: dirData.readUInt32LE(o + 68),
      child: dirData.readUInt32LE(o + 76),
      right: dirData.readUInt32LE(o + 72),
      start: dirData.readUInt32LE(o + 116),
      size: Number(dirData.readBigUInt64LE(o + 120))
    });
  }

  /* the mini stream lives in the root entry's normal FAT chain */
  const root = entries[0];
  const miniStream = root && root.type === 5 ? readChain(root.start) : Buffer.alloc(0);
  const readStream = (entry: Entry): Buffer => {
    if (entry.size === 0) return Buffer.alloc(0);
    if (entry.size < miniCutoff) {
      const parts = miniChain(entry.start).map((s) => miniStream.subarray(s * miniSectorSize, (s + 1) * miniSectorSize));
      return Buffer.concat(parts).subarray(0, entry.size);
    }
    return readChain(entry.start).subarray(0, entry.size);
  };

  const streams = new Map<string, Buffer>();
  const storages = new Map<string, string[]>();

  /* directory entries hang off red-black trees: left/right are siblings, child is the
   * first entry of the next level down */
  const walkTree = (index: number, prefix: string, depth: number): void => {
    if (index === 0xffffffff || index >= entries.length || depth > 64) return;
    const e = entries[index];
    if (!e || e.type === 0) return;
    walkTree(e.left, prefix, depth);
    visit(e, prefix, depth);
    walkTree(e.right, prefix, depth);
  };
  const visit = (e: Entry, prefix: string, depth: number): void => {
    const path = prefix ? `${prefix}\\${e.name}` : e.name;
    if (e.type === 2) { streams.set(path, readStream(e)); return; }
    if (e.type === 1 || e.type === 5) {
      storages.set(path, []);
      if (e.child !== 0xffffffff) walkTree(e.child, e.type === 5 ? '' : path, depth + 1);
    }
  };
  if (entries.length && entries[0]) {
    storages.set('', []);
    if (entries[0].child !== 0xffffffff) walkTree(entries[0].child, '', 0);
  }
  return { streams, storages };
}
