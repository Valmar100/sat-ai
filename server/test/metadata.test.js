import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripImageMetadata } from '../src/metadata.js';

const fixture = (f) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const has = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text));

test('JPEG: Exif (GPS, camera, time) and comments are removed; image data is untouched', () => {
  const src = fixture('photo-with-gps.jpg');
  assert.ok(has(src, 'Exif') && has(src, 'PhoneModel X') && has(src, 'taken by Sam'));
  const r = stripImageMetadata(src, 'image/jpeg');
  assert.equal(r.supported, true);
  assert.ok(r.removed >= 2);
  for (const t of ['Exif', 'PhoneModel X', 'PhoneMaker', '2026:12:14', 'taken by Sam']) assert.ok(!has(r.bytes, t), t);
  assert.deepEqual([...r.bytes.subarray(0, 2)], [0xff, 0xd8]);
  assert.deepEqual([...r.bytes.subarray(-2)], [0xff, 0xd9]);
  const scan = Buffer.from(src).indexOf(Buffer.from([0xff, 0xda]));
  assert.deepEqual(Buffer.from(r.bytes.subarray(r.bytes.length - (src.length - scan))), Buffer.from(src.subarray(scan)), 'compressed image data identical');
});

test('PNG: text chunks removed, image chunks kept', () => {
  const src = fixture('photo-with-text.png');
  assert.ok(has(src, 'Sam Rivera'));
  const r = stripImageMetadata(src, 'image/png');
  assert.ok(!has(r.bytes, 'Sam Rivera') && !has(r.bytes, 'tEXt'));
  assert.ok(has(r.bytes, 'IHDR') && has(r.bytes, 'IDAT') && has(r.bytes, 'IEND'));
});

test('other formats are left alone and reported as unsupported', () => {
  const r = stripImageMetadata(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), 'video/mp4');
  assert.equal(r.supported, false);
  assert.equal(stripImageMetadata(new Uint8Array([1, 2, 3]), 'image/jpeg').supported, false, 'not a real JPEG');
});
