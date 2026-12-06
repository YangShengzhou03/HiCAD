/* OrCAD DSN reader self-test: pure-buffer checks that run on every `npm test`, so a change in
 * the binary layout handling fails here instead of silently drawing the wrong picture. */

import assert from 'node:assert/strict';
import { ByteStream, decodeText, isTextual } from '../dist/server/orcad-dsn/bytes.js';
import { readStructureAt, structureEnd, preambleLength } from '../dist/server/orcad-dsn/prefix.js';
import { boundingCentreOf, centreOf } from '../dist/server/orcad-dsn/symbol.js';
import { placePoint } from '../dist/server/orcad-dsn/render.js';

let checked = 0;
const test = (name, fn) => {
  try { fn(); checked++; } catch (err) { console.error(`FAIL ${name}`); throw err; }
};

/* --- string decoding: ASCII stays as is, GBK text becomes readable Chinese ------------------ */
test('decodeText ASCII', () => {
  assert.equal(decodeText(Buffer.from('R-0201.Normal', 'latin1')), 'R-0201.Normal');
  assert.equal(decodeText(Buffer.from('NOTE 5V', 'latin1')), 'NOTE 5V');
});
test('decodeText GBK', () => {
  /* 启动方式 in GBK */
  const gbk = Buffer.from([0xc6, 0xf4, 0xb6, 0xaf, 0xb7, 0xbd, 0xca, 0xbd]);
  assert.equal(decodeText(gbk), '启动方式');
  assert.equal(isTextual('启动方式'), true);
  assert.equal(isTextual('   '), false);
});

/* --- record container: type + u32 size + 4 zero bytes, extent = start + 9 + size ----------- */
test('structure extent', () => {
  const body = Buffer.alloc(20);
  body[0] = 20;                                   /* WireScalar */
  body.writeUInt32LE(8, 1);                       /* 8 content bytes after the prefix */
  const end = structureEnd(body, 0);
  assert.equal(end, 17, 'extent must be start + 9 + size');
  const header = readStructureAt(body, 0);
  assert.equal(header.type, 20);
  assert.equal(header.end, 17);
});
test('preamble length', () => {
  const buf = Buffer.from([0xff, 0xe4, 0x5c, 0x39, 0x04, 0, 0, 0, 1, 2, 3, 4]);
  assert.equal(preambleLength(buf, 0), 12, 'preamble = 4 magic + u32 len + len bytes');
  assert.equal(preambleLength(Buffer.from('abcd'), 0), 0);
});

/* --- byte stream primitives ---------------------------------------------------------------- */
test('ByteStream reads little-endian fields and both string flavours', () => {
  const buf = Buffer.alloc(32);
  buf.writeInt32LE(-1234, 0);
  buf.writeUInt16LE(7, 4);
  buf.writeUInt16LE(5, 6);
  buf.write('HELLO', 8, 'latin1');
  buf[13] = 0;
  buf.write('ABC', 14, 'latin1');
  buf[17] = 0;
  const s = new ByteStream(buf);
  assert.equal(s.i32(), -1234);
  assert.equal(s.u16(), 7);
  assert.equal(s.stringLenZeroTerm(), 'HELLO');
  assert.equal(s.stringZeroTerm(), 'ABC');
});

/* --- geometry: rotation/mirror happen around the symbol centre ----------------------------- */
test('placePoint rotates clockwise around the centre', () => {
  const centre = { x: 0, y: 0 };
  /* a point to the right of the centre turns to below it under a clockwise quarter turn */
  const p = placePoint(10, 0, 1, false, centre);
  assert.equal(Math.round(p.x), 0);
  assert.equal(Math.round(p.y), -10);
  /* a full turn is the identity */
  const full = placePoint(10, 0, 4, false, centre);
  assert.equal(Math.round(full.x), 10);
  assert.equal(Math.round(full.y), 0);
});
test('placePoint mirrors through the centre before rotating', () => {
  const centre = { x: 5, y: 5 };
  const mirrored = placePoint(15, 5, 0, true, centre);
  assert.equal(Math.round(mirrored.x), -5, '15 is 10 right of the centre, mirroring puts it 10 left');
  assert.equal(Math.round(mirrored.y), 5);
  /* centre is a fixed point under both mirror and rotation */
  const fixed = placePoint(5, 5, 3, true, centre);
  assert.equal(Math.round(fixed.x), 5);
  assert.equal(Math.round(fixed.y), 5);
});
test('centreOf is the symbol origin, not the bounding-box centre', () => {
  /* The rotation/mirror centre is the symbol's origin {0,0}. Measured over 554 multi-pin parts
   * (tools/centre-convention.mjs): the origin reproduces 548/554 pin positions exactly, while the
   * bounding-box centre reproduces 367/554 with a mean error of 49 units - so the origin is the convention
   * the design uses, and this assertion pins that decision down. `boundingCentreOf` still returns the
   * geometric centre for anything that needs it. */
  const shapes = [
    { kind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 },
    { kind: 'rect', x1: 0, y1: -5, x2: 0, y2: 15 }
  ];
  const pins = [{ name: '1', start: { x: 0, y: 0 }, hot: { x: 20, y: 20 } }];
  assert.deepEqual(centreOf(shapes, pins), { x: 0, y: 0 });
  assert.deepEqual(boundingCentreOf(shapes, pins), { x: 5, y: 7.5 });
});

console.log(JSON.stringify({ status: 'PASS', checked }, null, 1));
