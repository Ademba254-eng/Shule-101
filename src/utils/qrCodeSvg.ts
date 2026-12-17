// Pure TypeScript, zero-dependency ISO/IEC 18004 QR Code (ECC Level M) SVG generator.
// Used locally in the browser so TOTP otpauth:// secrets never leave the device.

export interface QrMatrixResult {
  version: number;
  size: number;
  modules: boolean[][];
}

// [totalDataCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCW, group2Blocks, group2DataCW]
const QR_M_SPECS: ReadonlyArray<
  readonly [number, number, number, number, number, number]
> = [
  [0, 0, 0, 0, 0, 0], // placeholder index 0
  [16, 10, 1, 16, 0, 0], // V1 (21x21) - up to 14 UTF-8 bytes
  [28, 16, 1, 28, 0, 0], // V2 (25x25) - up to 26 bytes
  [44, 26, 1, 44, 0, 0], // V3 (29x29) - up to 42 bytes
  [64, 18, 2, 32, 0, 0], // V4 (33x33) - up to 62 bytes
  [86, 24, 2, 43, 0, 0], // V5 (37x37) - up to 84 bytes
  [108, 16, 4, 27, 0, 0], // V6 (41x41) - up to 106 bytes
  [124, 18, 4, 31, 0, 0], // V7 (45x45) - up to 122 bytes
  [154, 22, 2, 38, 2, 39], // V8 (49x49) - up to 152 bytes
  [182, 22, 3, 36, 2, 37], // V9 (53x53) - up to 180 bytes
  [216, 26, 4, 43, 1, 44], // V10 (57x57) - up to 213 bytes
  [254, 30, 1, 50, 4, 51], // V11 (61x61) - up to 251 bytes
  [290, 22, 6, 36, 2, 37], // V12 (65x65) - up to 287 bytes
];

const ALIGNMENT_POSITIONS: ReadonlyArray<readonly number[]> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
];

// GF(256) log/antilog lookup tables (primitive polynomial 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const buf = new Uint8Array(data.length + ecCount);
  buf.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return buf.slice(data.length);
}

function appendBits(target: number[], value: number, bitLength: number): void {
  for (let i = bitLength - 1; i >= 0; i--) {
    target.push((value >>> i) & 1);
  }
}

function selectVersionForByteCount(byteLen: number): number {
  for (let v = 1; v < QR_M_SPECS.length; v++) {
    const totalDataCW = QR_M_SPECS[v][0];
    const headerBytes = v >= 10 ? 3 : 2;
    if (byteLen <= totalDataCW - headerBytes) {
      return v;
    }
  }
  throw new Error(`QR payload length (${byteLen} bytes) exceeds maximum supported Version 12 M capacity.`);
}

function buildDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const totalDataCW = QR_M_SPECS[version][0];
  const totalBits = totalDataCW * 8;
  const bits: number[] = [];

  // Mode: Byte (0100)
  appendBits(bits, 0b0100, 4);
  // Character count indicator
  appendBits(bits, bytes.length, version >= 10 ? 16 : 8);
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    appendBits(bits, bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < terminatorLen; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalDataCW);
  let cwIndex = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    out[cwIndex++] = val;
  }

  let padToggle = 0;
  while (cwIndex < totalDataCW) {
    out[cwIndex++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return out;
}

function buildInterleavedBitStream(dataCW: Uint8Array, version: number): number[] {
  const [, ecPerBlock, g1Blocks, g1DataCW, g2Blocks, g2DataCW] = QR_M_SPECS[version];
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < g1Blocks; i++) {
    const slice = dataCW.slice(offset, offset + g1DataCW);
    offset += g1DataCW;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const slice = dataCW.slice(offset, offset + g2DataCW);
    offset += g2DataCW;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }

  const maxDataLen = Math.max(g1DataCW, g2DataCW);
  const codewords: number[] = [];
  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b].length) {
        codewords.push(dataBlocks[b][col]);
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      codewords.push(ecBlocks[b][col]);
    }
  }

  const stream: number[] = [];
  for (let i = 0; i < codewords.length; i++) {
    appendBits(stream, codewords[i], 8);
  }
  return stream;
}

function computeFormatInfoBits(maskPattern: number): number {
  // ECC Level M = 00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let d = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (d & (1 << i)) d ^= 0x537 << (i - 10);
  }
  return ((data << 10) | d) ^ 0x5412;
}

function computeVersionInfoBits(version: number): number {
  let d = version << 12;
  for (let i = 17; i >= 12; i--) {
    if (d & (1 << i)) d ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | d;
}

function createEmptyGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setupFunctionPatterns(version: number, size: number): {
  modules: boolean[][];
  isFunc: boolean[][];
} {
  const modules = createEmptyGrid(size);
  const isFunc = createEmptyGrid(size);

  const setFunc = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val;
      isFunc[r][c] = true;
    }
  };

  // Finder patterns + 1-module separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const isDark =
          dr >= 0 &&
          dr <= 6 &&
          dc >= 0 &&
          dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, isDark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setFunc(6, i, dark);
    setFunc(i, 6, dark);
  }

  // Alignment patterns
  const centers = ALIGNMENT_POSITIONS[version];
  for (const rCenter of centers) {
    for (const cCenter of centers) {
      // Skip if overlapping any finder pattern
      if (isFunc[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const isDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(rCenter + dr, cCenter + dc, isDark);
        }
      }
    }
  }

  // Reserve Format Info areas
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8][i] = true;
      isFunc[i][8] = true;
    }
  }
  for (let i = size - 8; i < size; i++) {
    isFunc[8][i] = true;
    isFunc[i][8] = true;
  }
  // Fixed Dark Module
  setFunc(size - 8, 8, true);

  // Version Information for versions >= 7
  if (version >= 7) {
    const vBits = computeVersionInfoBits(version);
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        const bit = ((vBits >>> (i * 3 + j)) & 1) === 1;
        setFunc(i, size - 11 + j, bit);
        setFunc(size - 11 + j, i, bit);
      }
    }
  }

  return { modules, isFunc };
}

function drawFormatInfo(modules: boolean[][], size: number, maskPattern: number): void {
  const fmt = computeFormatInfoBits(maskPattern);

  // Top-left horizontal (bits 14..7) & vertical (bits 6..0)
  for (let k = 0; k <= 5; k++) {
    modules[8][k] = ((fmt >>> (14 - k)) & 1) === 1;
  }
  modules[8][7] = ((fmt >>> 8) & 1) === 1;
  modules[8][8] = ((fmt >>> 7) & 1) === 1;
  modules[7][8] = ((fmt >>> 6) & 1) === 1;
  for (let k = 0; k <= 5; k++) {
    modules[5 - k][8] = ((fmt >>> (5 - k)) & 1) === 1;
  }

  // Bottom-left vertical (bits 14..8) & Top-right horizontal (bits 7..0)
  for (let k = 0; k <= 6; k++) {
    modules[size - 1 - k][8] = ((fmt >>> (14 - k)) & 1) === 1;
  }
  for (let k = 0; k <= 7; k++) {
    modules[8][size - 8 + k] = ((fmt >>> (7 - k)) & 1) === 1;
  }
}

function placeDataBits(modules: boolean[][], isFunc: boolean[][], size: number, bits: number[]): void {
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (!isFunc[r][c]) {
          modules[r][c] = bitIdx < bits.length ? bits[bitIdx++] === 1 : false;
        }
      }
    }
    upward = !upward;
  }
}

function maskMatches(pattern: number, r: number, c: number): boolean {
  switch (pattern) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function applyMask(modules: boolean[][], isFunc: boolean[][], size: number, pattern: number): boolean[][] {
  const out = modules.map((row) => row.slice());
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r][c] && maskMatches(pattern, r, c)) {
        out[r][c] = !out[r][c];
      }
    }
  }
  drawFormatInfo(out, size, pattern);
  return out;
}

function scoreMaskPenalty(grid: boolean[][], size: number): number {
  let penalty = 0;

  // N1: 5+ consecutive same-color modules in row or column
  for (let r = 0; r < size; r++) {
    let runColor = grid[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (grid[r][c + 1] === v && grid[r + 1][c] === v && grid[r + 1][c + 1] === v) {
        penalty += 3;
      }
    }
  }

  // N3: 1:1:3:1:1 finder-like ratio with 4 light modules on either side
  const matchesN3 = (seq: boolean[]): number => {
    let count = 0;
    for (let i = 0; i <= seq.length - 11; i++) {
      const a =
        seq[i] &&
        !seq[i + 1] &&
        seq[i + 2] &&
        seq[i + 3] &&
        seq[i + 4] &&
        !seq[i + 5] &&
        seq[i + 6] &&
        !seq[i + 7] &&
        !seq[i + 8] &&
        !seq[i + 9] &&
        !seq[i + 10];
      const b =
        !seq[i] &&
        !seq[i + 1] &&
        !seq[i + 2] &&
        !seq[i + 3] &&
        seq[i + 4] &&
        !seq[i + 5] &&
        seq[i + 6] &&
        seq[i + 7] &&
        seq[i + 8] &&
        !seq[i + 9] &&
        seq[i + 10];
      if (a || b) count += 40;
    }
    return count;
  };

  for (let r = 0; r < size; r++) {
    penalty += matchesN3(grid[r]);
  }
  for (let c = 0; c < size; c++) {
    const col: boolean[] = [];
    for (let r = 0; r < size; r++) col.push(grid[r][c]);
    penalty += matchesN3(col);
  }

  // N4: balance of dark modules vs 50%
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c]) darkCount++;
    }
  }
  const pct = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function generateQrMatrix(text: string): QrMatrixResult {
  const bytes = new TextEncoder().encode(text);
  const version = selectVersionForByteCount(bytes.length);
  const size = 17 + 4 * version;

  const dataCW = buildDataCodewords(bytes, version);
  const bitStream = buildInterleavedBitStream(dataCW, version);

  const { modules, isFunc } = setupFunctionPatterns(version, size);
  placeDataBits(modules, isFunc, size, bitStream);

  let bestGrid = applyMask(modules, isFunc, size, 0);
  let bestScore = scoreMaskPenalty(bestGrid, size);
  for (let mask = 1; mask < 8; mask++) {
    const candidate = applyMask(modules, isFunc, size, mask);
    const score = scoreMaskPenalty(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return { version, size, modules: bestGrid };
}

export function buildQrSvgPath(matrix: QrMatrixResult): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}
