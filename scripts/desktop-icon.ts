/**
 * Generates the desktop icon without an image dependency. The mark mirrors the
 * in-app sprocket: a rounded slate tile with an orange hub and eight spokes.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const size = 512;
const samples = 4;
const background = [46, 63, 80, 255] as const;
const accent = [255, 122, 89, 255] as const;

function insideRoundedRect(x: number, y: number) {
  const radius = 96;
  const min = 8;
  const max = size - 8;
  const clampedX = Math.min(Math.max(x, min + radius), max - radius);
  const clampedY = Math.min(Math.max(y, min + radius), max - radius);
  return (x - clampedX) ** 2 + (y - clampedY) ** 2 <= radius ** 2 && x >= min && x <= max && y >= min && y <= max;
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function sample(x: number, y: number): readonly [number, number, number, number] {
  const cx = size / 2;
  const cy = size / 2;
  if (!insideRoundedRect(x, y)) return [0, 0, 0, 0];
  if (Math.hypot(x - cx, y - cy) <= 74) return accent;
  for (let index = 0; index < 8; index += 1) {
    const angle = (index * Math.PI) / 4;
    const ax = cx + Math.cos(angle) * 104;
    const ay = cy + Math.sin(angle) * 104;
    const bx = cx + Math.cos(angle) * 160;
    const by = cy + Math.sin(angle) * 160;
    if (distanceToSegment(x, y, ax, ay, bx, by) <= 11) return accent;
  }
  return background;
}

const pixels = Buffer.alloc(size * size * 4);
for (let y = 0; y < size; y += 1) {
  for (let x = 0; x < size; x += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < samples; sy += 1) {
      for (let sx = 0; sx < samples; sx += 1) {
        const color = sample(x + (sx + 0.5) / samples, y + (sy + 0.5) / samples);
        r += color[0] * color[3];
        g += color[1] * color[3];
        b += color[2] * color[3];
        a += color[3];
      }
    }
    const offset = (y * size + x) * 4;
    if (a === 0) continue;
    pixels[offset] = Math.round(r / a);
    pixels[offset + 1] = Math.round(g / a);
    pixels[offset + 2] = Math.round(b / a);
    pixels[offset + 3] = Math.round(a / (samples * samples));
  }
}

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of input) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0);
header.writeUInt32BE(size, 4);
header[8] = 8;
header[9] = 6;
const scanlines = Buffer.alloc(size * (size * 4 + 1));
for (let y = 0; y < size; y += 1) {
  const row = y * (size * 4 + 1);
  scanlines[row] = 0;
  pixels.copy(scanlines, row + 1, y * size * 4, (y + 1) * size * 4);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", header),
  chunk("IDAT", deflateSync(scanlines, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
const target = resolve(import.meta.dir, "../desktop/build-resources/icon.png");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, png);
console.log(`[desktop] wrote ${target} (${png.length} bytes)`);
