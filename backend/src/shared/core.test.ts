/* Headless checks for HiCAD Lite core. */
import assert from 'node:assert/strict';
import { Doc, History, rectNorm, bboxOf, dist, hitTest, makeEntity, moveEntity, snapPoints } from './core.js';

const doc = new Doc();
assert.equal(doc.layers.length, 2);
assert.equal(doc.currentLayer, '0');

const line = makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }, '0');
const rect = makeEntity('rect', { p1: { x: 10, y: 20 }, p2: { x: 60, y: 70 } }, '0');
const circle = makeEntity('circle', { c: { x: 120, y: 60 }, r: 25 }, '0');
const text = makeEntity('text', { p: { x: 10, y: 90 }, text: 'HiCAD', h: 5 }, '0');
[line, rect, circle, text].forEach((e) => doc.add(e));
assert.equal(doc.entities.length, 4);

const poly = makeEntity('polyline', { pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }], closed: false }, '0');
assert.ok(hitTest(poly, { x: 15, y: 0 }, 0.01), 'polyline hit');
assert.ok(snapPoints(poly).length >= 5, 'polyline snaps');
assert.ok(bboxOf([poly])?.x2 === 30, 'polyline bbox');

const b = doc.extents();
assert.ok(b && b.x1 <= 0 && b.x2 >= 145 && b.y1 <= 0 && b.y2 >= 95, 'extents cover all entities');
assert.ok(hitTest(line, { x: 50, y: 0 }, 0.01), 'line hit');
assert.ok(hitTest(circle, { x: 145, y: 60 }, 0.5), 'circle rim hit');
assert.ok(!hitTest(circle, { x: 120, y: 60 }, 1), 'circle center is not on the rim');

const snaps = snapPoints(line);
assert.ok(snaps.some((s) => s.type === 'mid' && Math.abs(s.p.x - 50) < 1e-9), 'line midpoint snap');

const moved = moveEntity(line, 10, 5);
assert.equal(moved.id, line.id);
assert.ok(Math.abs(moved.p1.x - 10) < 1e-9 && Math.abs(moved.p1.y - 5) < 1e-9, 'move keeps id and shifts');

const hist = new History(doc);
doc.removeMany([line.id]);
hist.push();
assert.ok(hist.canUndo());
hist.undo();
assert.equal(doc.entities.length, 4, 'undo restores entities');

const layer = doc.addLayer('辅助', '#45d6e8');
assert.ok(layer);
assert.equal(doc.addLayer('辅助', '#fff'), null, 'duplicate layer rejected');
doc.currentLayer = '辅助';
doc.add(makeEntity('line', { p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } }, '辅助'));
assert.equal(doc.layerCount('辅助'), 1);
assert.ok(doc.delLayer('辅助'), 'non-default layer deleted');
assert.equal(doc.currentLayer, '0', 'current layer falls back to 0');

const round = new Doc(JSON.parse(JSON.stringify(doc.serialize())));
assert.equal(round.entities.length, doc.entities.length, 'serialize round-trip');
assert.equal(round.layers.length, doc.layers.length, 'layers round-trip');

const box = bboxOf(doc.entities);
assert.ok(box && rectNorm(rect).x2 - rectNorm(rect).x1 > 0, 'bounding box helper');
assert.ok(dist({ x: 0, y: 0 }, { x: 3, y: 4 }) === 5, 'distance helper');

console.log(JSON.stringify({
  entities: doc.entities.length,
  layers: doc.layers.length,
  extents: b ? [b.x1, b.y1, b.x2, b.y2].map((v) => Math.round(v * 100) / 100) : null,
  status: 'PASS'
}, null, 2));
