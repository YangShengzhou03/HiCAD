/* Minimal PNG encoder (no third-party library).
 *
 * Two callers produce raster data in this project - the OLE bitmap decoder (bmp.ts) and the
 * canvas used to draw an embedded Excel sheet (raster.ts) - and each had its own copy of the
 * CRC table, chunk writer and IHDR assembly. They share this one instead.
 *
 * The input is raw PNG scanlines: for every row one filter byte (0 = none) followed by the
 * RGB triples of that row, top row first. */

import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

/** Bytes one scanline of an 8-bit truecolour image occupies, filter byte included. */
export const pngStride = (width: number): number => width * 3 + 1;

/** Encode 8-bit truecolour scanlines (filter byte + RGB per pixel) as a PNG. */
export function encodePng(width: number, height: number, scanlines: Buffer, level = 6): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   /* bit depth */
  ihdr[9] = 2;   /* colour type: truecolour */
  ihdr[10] = 0;  /* deflate */
  ihdr[11] = 0;  /* adaptive filtering */
  ihdr[12] = 0;  /* no interlace */

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines, { level })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
