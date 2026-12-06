/* Minimal BMP -> PNG conversion.
 *
 * OLE pictures pasted into a DWG are stored as Windows bitmaps, which browsers can show but
 * PDFKit cannot embed. Decoding a 24/32-bit BI_RGB or BI_BITFIELDS bitmap and re-encoding it
 * as PNG fixes both problems at once and shrinks the payload by an order of magnitude. */

import { encodePng, pngStride } from './png.js';

/** Decode a BMP and re-encode it as PNG; null when the format is not supported. */
export function bmpToPng(bmp: Buffer): Buffer | null {
  if (bmp.length < 54 || bmp[0] !== 0x42 || bmp[1] !== 0x4d) return null;
  const dataOffset = bmp.readUInt32LE(10);
  const headerSize = bmp.readUInt32LE(14);
  if (headerSize < 40) return null;
  const width = bmp.readInt32LE(18);
  const rawHeight = bmp.readInt32LE(22);
  const bpp = bmp.readUInt16LE(28);
  const compression = bmp.readUInt32LE(30);
  if (width <= 0 || width > 20000 || rawHeight === 0 || Math.abs(rawHeight) > 20000) return null;
  if (bpp !== 24 && bpp !== 32) return null;
  /* 0 = BI_RGB, 3 = BI_BITFIELDS (the blue/green/red masks are the plain BGR order here) */
  if (compression !== 0 && compression !== 3) return null;

  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const bytesPerPixel = bpp / 8;
  const rowBytes = Math.floor((bpp * width + 31) / 32) * 4;
  if (dataOffset + rowBytes * height > bmp.length) return null;

  /* PNG scanlines: one filter byte (0 = none) then RGB triples, top row first */
  const stride = pngStride(width);
  const scanlines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const srcRow = dataOffset + (topDown ? y : height - 1 - y) * rowBytes;
    const dst = y * stride;
    for (let x = 0; x < width; x++) {
      const p = srcRow + x * bytesPerPixel;
      scanlines[dst + 1 + x * 3] = bmp[p + 2] || 0;      /* R */
      scanlines[dst + 2 + x * 3] = bmp[p + 1] || 0;      /* G */
      scanlines[dst + 3 + x * 3] = bmp[p] || 0;          /* B */
    }
  }

  return encodePng(width, height, scanlines);
}
