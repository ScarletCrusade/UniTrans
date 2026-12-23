const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Generate a sleek 256x256 PNG + ICO icon (violet-to-rose rounded square with crisp "UT" monogram)
const SIZE = 256;
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);

function inRoundedRect(x, y, size, radius) {
  const cx = Math.max(radius, Math.min(size - 1 - radius, x));
  const cy = Math.max(radius, Math.min(size - 1 - radius, y));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function isLetterPixel(x, y) {
  // Crisp geometric "U" (left) and "T" (right) in white
  // U: x in [44..122], y in [66..190], stroke width 22
  const inULeft = x >= 44 && x <= 66 && y >= 66 && y <= 168;
  const inURight = x >= 100 && x <= 122 && y >= 66 && y <= 168;
  const inUBottom = x >= 44 && x <= 122 && y >= 166 && y <= 188;
  const inU = inULeft || inURight || inUBottom;

  // T: x in [138..214], y in [66..188], stroke width 22
  const inTTop = x >= 136 && x <= 214 && y >= 66 && y <= 88;
  const inTStem = x >= 164 && x <= 186 && y >= 66 && y <= 188;
  const inT = inTTop || inTStem;

  return inU || inT;
}

for (let y = 0; y < SIZE; y++) {
  const rowStart = y * (SIZE * 4 + 1);
  raw[rowStart] = 0; // filter type 0
  for (let x = 0; x < SIZE; x++) {
    const px = rowStart + 1 + x * 4;
    if (!inRoundedRect(x, y, SIZE, 52)) {
      raw[px] = 0;
      raw[px + 1] = 0;
      raw[px + 2] = 0;
      raw[px + 3] = 0;
      continue;
    }

    const t = (x + y) / (SIZE * 2);
    // Gradient from #7c5cff (124,92,255) to #f43f5e (244,63,94)
    let r = Math.round(124 + (244 - 124) * t);
    let g = Math.round(92 + (63 - 92) * t);
    let b = Math.round(255 + (94 - 255) * t);

    // Subtle dark inner border highlight
    const inner = inRoundedRect(x, y, SIZE, 46) && x > 6 && x < SIZE - 7 && y > 6 && y < SIZE - 7;
    if (!inner) {
      r = Math.min(255, r + 28);
      g = Math.min(255, g + 28);
      b = Math.min(255, b + 28);
    }

    if (isLetterPixel(x, y)) {
      r = 255;
      g = 255;
      b = 255;
    }

    raw[px] = r;
    raw[px + 1] = g;
    raw[px + 2] = b;
    raw[px + 3] = 255;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', idat),
  pngChunk('IEND', Buffer.alloc(0)),
]);

// Build valid Windows ICO wrapping the 256x256 PNG
const icoHeader = Buffer.alloc(6 + 16);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type = ICO
icoHeader.writeUInt16LE(1, 4); // count = 1
icoHeader[6] = 0; // width 256
icoHeader[7] = 0; // height 256
icoHeader[8] = 0; // colors
icoHeader[9] = 0; // reserved
icoHeader.writeUInt16LE(1, 10); // planes
icoHeader.writeUInt16LE(32, 12); // bpp
icoHeader.writeUInt32LE(png.length, 14); // image size
icoHeader.writeUInt32LE(22, 18); // offset
const ico = Buffer.concat([icoHeader, png]);

const outDir = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('Generated icon.png and icon.ico in', outDir);
