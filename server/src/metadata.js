// Removes hidden metadata (GPS location, time, camera and phone model, comments) from photos,
// so an anonymous tip cannot be traced through its pictures. Pure: works on a Uint8Array in Node
// and in the browser. Handles JPEG and PNG; other formats are returned unchanged with supported=false.

// JPEG: drop APP1 (Exif, XMP), APP12, APP13 (IPTC/Photoshop), APP15 and comments. Keep APP0 (JFIF),
// APP2 (ICC color profile) and APP14 (Adobe color transform), which affect how the photo looks.
const JPEG_DROP = new Set([0xe1, 0xec, 0xed, 0xef, 0xfe]);
// PNG: drop text, time and Exif chunks.
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out = [b.subarray(0, 2)];
  let i = 2; let removed = 0;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xd9) { out.push(b.subarray(i, i + 2)); i += 2; break; }
    if (marker === 0xda) { out.push(b.subarray(i)); i = b.length; break; } // start of scan: image data follows
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    if (JPEG_DROP.has(marker)) removed++;
    else out.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return { parts: out, removed };
}

function stripPng(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((v, k) => b[k] === v)) return null;
  const out = [b.subarray(0, 8)];
  let i = 8; let removed = 0;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (PNG_DROP.has(type)) removed++;
    else out.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return { parts: out, removed };
}

export function stripImageMetadata(bytes, mime) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const r = mime === 'image/jpeg' ? stripJpeg(b) : mime === 'image/png' ? stripPng(b) : undefined;
  if (r === undefined) return { bytes: b, supported: false, removed: 0 };
  if (r === null) return { bytes: b, supported: false, removed: 0, error: 'Could not read the file' };
  const total = r.parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of r.parts) { out.set(p, o); o += p.length; }
  return { bytes: out, supported: true, removed: r.removed };
}
