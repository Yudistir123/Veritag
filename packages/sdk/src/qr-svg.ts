export type QrEccLevel = "L" | "M" | "Q" | "H";

export interface QrSvgOptions {
  size?: number;
  margin?: number;
  darkColor?: string;
  lightColor?: string;
  label?: string;
  eccLevel?: QrEccLevel;
}

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecCodewordsPerBlock: number;
  numBlocksGroup1: number;
  dataCodewordsGroup1: number;
  numBlocksGroup2: number;
  dataCodewordsGroup2: number;
  alignmentCenters: number[];
}

type EcBlockTuple = readonly [
  ecCodewordsPerBlock: number,
  numBlocksGroup1: number,
  dataCodewordsGroup1: number,
  numBlocksGroup2: number,
  dataCodewordsGroup2: number,
];

interface VersionBase {
  version: number;
  totalCodewords: number;
  alignmentCenters: number[];
}

const VERSION_BASE: readonly VersionBase[] = [
  { version: 1, totalCodewords: 26, alignmentCenters: [] },
  { version: 2, totalCodewords: 44, alignmentCenters: [6, 18] },
  { version: 3, totalCodewords: 70, alignmentCenters: [6, 22] },
  { version: 4, totalCodewords: 100, alignmentCenters: [6, 26] },
  { version: 5, totalCodewords: 134, alignmentCenters: [6, 30] },
  { version: 6, totalCodewords: 172, alignmentCenters: [6, 34] },
  { version: 7, totalCodewords: 196, alignmentCenters: [6, 22, 38] },
  { version: 8, totalCodewords: 242, alignmentCenters: [6, 24, 42] },
  { version: 9, totalCodewords: 292, alignmentCenters: [6, 26, 46] },
  { version: 10, totalCodewords: 346, alignmentCenters: [6, 28, 50] },
  { version: 11, totalCodewords: 404, alignmentCenters: [6, 30, 54] },
  { version: 12, totalCodewords: 466, alignmentCenters: [6, 32, 58] },
  { version: 13, totalCodewords: 532, alignmentCenters: [6, 34, 62] },
  { version: 14, totalCodewords: 581, alignmentCenters: [6, 26, 46, 66] },
];

// ISO/IEC 18004 Table 9 EC block specifications for Versions 1..14 across Levels L, M, Q, H
const ECC_BLOCK_SPECS: Record<QrEccLevel, readonly EcBlockTuple[]> = {
  L: [
    [7, 1, 19, 0, 0],
    [10, 1, 34, 0, 0],
    [15, 1, 55, 0, 0],
    [20, 1, 80, 0, 0],
    [26, 1, 108, 0, 0],
    [18, 2, 68, 0, 0],
    [20, 2, 78, 0, 0],
    [24, 2, 97, 0, 0],
    [30, 2, 116, 0, 0],
    [18, 2, 68, 2, 69],
    [20, 4, 81, 0, 0],
    [24, 2, 92, 2, 93],
    [26, 4, 107, 0, 0],
    [30, 3, 115, 1, 116],
  ],
  M: [
    [10, 1, 16, 0, 0],
    [16, 1, 28, 0, 0],
    [26, 1, 44, 0, 0],
    [18, 2, 32, 0, 0],
    [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0],
    [18, 4, 31, 0, 0],
    [22, 2, 38, 2, 39],
    [22, 3, 36, 2, 37],
    [26, 4, 43, 1, 44],
    [30, 1, 50, 4, 51],
    [22, 6, 36, 2, 37],
    [22, 8, 37, 1, 38],
    [24, 4, 40, 5, 41],
  ],
  Q: [
    [13, 1, 13, 0, 0],
    [22, 1, 22, 0, 0],
    [18, 2, 17, 0, 0],
    [26, 2, 24, 0, 0],
    [18, 2, 15, 2, 16],
    [24, 4, 19, 0, 0],
    [18, 2, 14, 4, 15],
    [22, 4, 18, 2, 19],
    [20, 4, 16, 4, 17],
    [24, 6, 19, 2, 20],
    [28, 4, 22, 4, 23],
    [26, 4, 20, 6, 21],
    [24, 8, 20, 4, 21],
    [20, 11, 16, 5, 17],
  ],
  H: [
    [17, 1, 9, 0, 0],
    [28, 1, 16, 0, 0],
    [22, 2, 13, 0, 0],
    [16, 4, 9, 0, 0],
    [22, 2, 11, 2, 12],
    [28, 4, 15, 0, 0],
    [26, 4, 13, 1, 14],
    [26, 4, 14, 2, 15],
    [24, 4, 12, 4, 13],
    [28, 6, 15, 2, 16],
    [24, 3, 12, 8, 13],
    [28, 7, 14, 4, 15],
    [22, 12, 11, 4, 12],
    [24, 11, 12, 5, 13],
  ],
};

// ISO/IEC 18004 §7.9 Format information 2-bit ECC level indicators
const ECC_FORMAT_BITS: Record<QrEccLevel, number> = {
  L: 0b01,
  M: 0b00,
  Q: 0b11,
  H: 0b10,
};

// GF(256) tables with primitive polynomial 0x11d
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
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      const pj = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ pj;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(pj, root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = (data[i] ?? 0) ^ (rem[0] ?? 0);
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
      }
    }
  }
  return rem;
}

function selectVersion(byteLength: number, eccLevel: QrEccLevel): VersionSpec {
  const ecTable = ECC_BLOCK_SPECS[eccLevel];
  let maxCapacity = 0;
  for (let i = 0; i < VERSION_BASE.length; i++) {
    const base = VERSION_BASE[i]!;
    const ecTuple = ecTable[i]!;
    const [ecCodewordsPerBlock, numBlocksGroup1, dataCodewordsGroup1, numBlocksGroup2, dataCodewordsGroup2] =
      ecTuple;
    const totalDataCodewords =
      numBlocksGroup1 * dataCodewordsGroup1 + numBlocksGroup2 * dataCodewordsGroup2;
    const headerBits = base.version <= 9 ? 4 + 8 : 4 + 16;
    const maxBytes = Math.floor((totalDataCodewords * 8 - headerBits) / 8);
    maxCapacity = maxBytes;
    if (byteLength <= maxBytes) {
      return {
        version: base.version,
        totalCodewords: base.totalCodewords,
        ecCodewordsPerBlock,
        numBlocksGroup1,
        dataCodewordsGroup1,
        numBlocksGroup2,
        dataCodewordsGroup2,
        alignmentCenters: base.alignmentCenters,
      };
    }
  }
  throw new Error(
    `QR payload too large (${byteLength} bytes; max supported for ECC ${eccLevel} is ${maxCapacity} bytes)`,
  );
}

function buildDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCodewords =
    spec.numBlocksGroup1 * spec.dataCodewordsGroup1 +
    spec.numBlocksGroup2 * spec.dataCodewordsGroup2;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const capacityBits = totalDataCodewords * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = new Uint8Array(totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | (bits[i + b] ?? 0);
    }
    codewords[byteIdx++] = val;
  }

  const padBytes = [0xec, 0x11] as const;
  let padIdx = 0;
  while (byteIdx < totalDataCodewords) {
    codewords[byteIdx++] = padBytes[padIdx % 2] ?? 0xec;
    padIdx++;
  }
  return codewords;
}

function interleaveCodewords(dataCodewords: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.numBlocksGroup1; i++) {
    const block = dataCodewords.subarray(offset, offset + spec.dataCodewordsGroup1);
    offset += spec.dataCodewordsGroup1;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, spec.ecCodewordsPerBlock));
  }
  for (let i = 0; i < spec.numBlocksGroup2; i++) {
    const block = dataCodewords.subarray(offset, offset + spec.dataCodewordsGroup2);
    offset += spec.dataCodewordsGroup2;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, spec.ecCodewordsPerBlock));
  }

  const result = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;
  const maxDataLen = Math.max(spec.dataCodewordsGroup1, spec.dataCodewordsGroup2);
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        result[outIdx++] = block[col] ?? 0;
      }
    }
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col++) {
    for (const block of ecBlocks) {
      result[outIdx++] = block[col] ?? 0;
    }
  }
  return result;
}

function shouldMaskModule(maskPattern: number, r: number, c: number): boolean {
  switch (maskPattern) {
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
      return (r * c) % 2 + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function writeFormatInfo(
  modules: boolean[][],
  eccLevel: QrEccLevel,
  maskPattern: number,
): void {
  const size = modules.length;
  const formatData = (ECC_FORMAT_BITS[eccLevel] << 3) | maskPattern;
  let fRem = formatData;
  for (let i = 0; i < 10; i++) {
    fRem = (fRem << 1) ^ ((fRem >>> 9) * 0x537);
  }
  const formatBits = ((formatData << 10) | fRem) ^ 0x5412;
  const setBit = (r: number, c: number, bitIdx: number) => {
    const row = modules[r];
    if (row) {
      row[c] = ((formatBits >>> bitIdx) & 1) !== 0;
    }
  };

  for (let i = 0; i <= 5; i++) setBit(8, i, i);
  setBit(8, 7, 6);
  setBit(8, 8, 7);
  setBit(7, 8, 8);
  for (let i = 9; i < 15; i++) setBit(14 - i, 8, i);

  for (let i = 0; i < 8; i++) setBit(size - 1 - i, 8, i);
  for (let i = 8; i < 15; i++) setBit(8, size - 15 + i, i);
  const darkRow = modules[size - 8];
  if (darkRow) {
    darkRow[8] = true;
  }
}

function countFinderLikePatterns(line: readonly boolean[]): number {
  let count = 0;
  for (let i = 0; i <= line.length - 11; i++) {
    // D L D D D L D L L L L
    if (
      line[i] === true &&
      line[i + 1] === false &&
      line[i + 2] === true &&
      line[i + 3] === true &&
      line[i + 4] === true &&
      line[i + 5] === false &&
      line[i + 6] === true &&
      line[i + 7] === false &&
      line[i + 8] === false &&
      line[i + 9] === false &&
      line[i + 10] === false
    ) {
      count++;
    }
    // L L L L D L D D D L D
    if (
      line[i] === false &&
      line[i + 1] === false &&
      line[i + 2] === false &&
      line[i + 3] === false &&
      line[i + 4] === true &&
      line[i + 5] === false &&
      line[i + 6] === true &&
      line[i + 7] === true &&
      line[i + 8] === true &&
      line[i + 9] === false &&
      line[i + 10] === true
    ) {
      count++;
    }
  }
  return count;
}

/**
 * Computes the ISO/IEC 18004 §7.8.3 penalty score across all 4 evaluation rules.
 */
function evaluatePenaltyScore(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1 & Rule 3: Evaluate rows and columns
  const colLine = new Array<boolean>(size);
  for (let r = 0; r < size; r++) {
    const row = modules[r]!;
    let rowRunColor = row[0] ?? false;
    let rowRunLen = 1;
    for (let c = 1; c < size; c++) {
      const val = row[c] ?? false;
      if (val === rowRunColor) {
        rowRunLen++;
      } else {
        if (rowRunLen >= 5) penalty += 3 + (rowRunLen - 5);
        rowRunColor = val;
        rowRunLen = 1;
      }
    }
    if (rowRunLen >= 5) penalty += 3 + (rowRunLen - 5);
    penalty += countFinderLikePatterns(row) * 40;
  }

  for (let c = 0; c < size; c++) {
    let colRunColor = modules[0]?.[c] ?? false;
    let colRunLen = 1;
    colLine[0] = colRunColor;
    for (let r = 1; r < size; r++) {
      const val = modules[r]?.[c] ?? false;
      colLine[r] = val;
      if (val === colRunColor) {
        colRunLen++;
      } else {
        if (colRunLen >= 5) penalty += 3 + (colRunLen - 5);
        colRunColor = val;
        colRunLen = 1;
      }
    }
    if (colRunLen >= 5) penalty += 3 + (colRunLen - 5);
    penalty += countFinderLikePatterns(colLine) * 40;
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    const rowA = modules[r]!;
    const rowB = modules[r + 1]!;
    for (let c = 0; c < size - 1; c++) {
      const color = rowA[c];
      if (color === rowA[c + 1] && color === rowB[c] && color === rowB[c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: Proportion of dark modules relative to 50%
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    const row = modules[r]!;
    for (let c = 0; c < size; c++) {
      if (row[c]) darkCount++;
    }
  }
  const percent = (darkCount * 100) / (size * size);
  const prev5 = Math.floor(percent / 5) * 5;
  const next5 = Math.ceil(percent / 5) * 5;
  const k = Math.min(Math.abs(prev5 - 50), Math.abs(next5 - 50)) / 5;
  penalty += k * 10;

  return penalty;
}

/**
 * Generates a boolean 2D QR matrix (true = dark module) for the given string payload
 * using the requested ECC level (default "L") and ISO/IEC 18004 8-mask penalty selection.
 */
export function encodeQrMatrix(payload: string, eccLevel: QrEccLevel = "L"): boolean[][] {
  const bytes = new TextEncoder().encode(payload);
  const spec = selectVersion(bytes.length, eccLevel);
  const size = spec.version * 4 + 17;

  const baseModules: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFunctionModule = (r: number, c: number, dark: boolean) => {
    const modRow = baseModules[r];
    const fnRow = isFunction[r];
    if (modRow && fnRow && c >= 0 && c < size) {
      modRow[c] = dark;
      fnRow[c] = true;
    }
  };

  // Finder patterns + separators
  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunctionModule(r, c, inOuter && (onBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = centers[i] ?? 0;
      const cc = centers[j] ?? 0;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunctionModule(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunctionModule(8, i, false);
      setFunctionModule(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunctionModule(8, size - 1 - i, false);
    setFunctionModule(size - 1 - i, 8, false);
  }
  setFunctionModule(size - 8, 8, true);

  // Reserve version info areas for version >= 7
  if (spec.version >= 7) {
    let rem = spec.version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const vBits = (spec.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunctionModule(a, b, bit);
      setFunctionModule(b, a, bit);
    }
  }

  // Place raw unmasked data + EC bits in zigzag columns
  const codewords = interleaveCodewords(buildDataCodewords(bytes, spec), spec);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - vert : vert;
      const fnRow = isFunction[r];
      const modRow = baseModules[r];
      if (!fnRow || !modRow) continue;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!fnRow[c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            const cw = codewords[bitIdx >>> 3] ?? 0;
            dark = ((cw >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
          modRow[c] = dark;
        }
      }
    }
  }

  // Evaluate all 8 masks and select the minimum-penalty mask
  let bestModules: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let maskPattern = 0; maskPattern < 8; maskPattern++) {
    const candidate: boolean[][] = Array.from({ length: size }, (_, r) => {
      const srcRow = baseModules[r]!;
      const fnRow = isFunction[r]!;
      return Array.from({ length: size }, (__, c) => {
        const dark = srcRow[c] ?? false;
        return !fnRow[c] && shouldMaskModule(maskPattern, r, c) ? !dark : dark;
      });
    });

    writeFormatInfo(candidate, eccLevel, maskPattern);
    const penalty = evaluatePenaltyScore(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return bestModules!;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

/**
 * Generates a self-contained SVG string for a QR code encoding `payload`.
 */
export function generateQrSvg(payload: string, options: QrSvgOptions = {}): string {
  const matrix = encodeQrMatrix(payload, options.eccLevel ?? "L");
  const moduleCount = matrix.length;
  const margin = options.margin ?? 2;
  const size = options.size ?? 256;
  if (!Number.isFinite(margin) || margin < 0) {
    throw new VeritagError("QR margin must be a non-negative finite number", "INVALID_QR_OPTIONS");
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new VeritagError("QR size must be a positive finite number", "INVALID_QR_OPTIONS");
  }

  const darkColor = escapeXml(options.darkColor ?? "#0f172a");
  const lightColor = escapeXml(options.lightColor ?? "#ffffff");
  const viewBoxWidth = moduleCount + margin * 2;
  const hasCaption = typeof options.caption === "string" && options.caption.length > 0;
  const captionUnits = hasCaption ? Math.max(4, Math.ceil(viewBoxWidth * 0.14)) : 0;
  const viewBoxHeight = viewBoxWidth + captionUnits;
  const svgHeight = hasCaption ? Math.round(size * (viewBoxHeight / viewBoxWidth)) : size;

  let pathData = "";
  const rCorner = 0.25;
  for (let r = 0; r < moduleCount; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < moduleCount; c++) {
      if (row[c]) {
        const x = c + margin;
        const y = r + margin;
        if (options.rounded) {
          const span = 1 - 2 * rCorner;
          pathData += `M${x + rCorner},${y}h${span}a${rCorner},${rCorner} 0 0 1 ${rCorner},${rCorner}v${span}a${rCorner},${rCorner} 0 0 1 -${rCorner},${rCorner}h-${span}a${rCorner},${rCorner} 0 0 1 -${rCorner},-${rCorner}v-${span}a${rCorner},${rCorner} 0 0 1 ${rCorner},-${rCorner}z`;
        } else {
          pathData += `M${x},${y}h1v1h-1z`;
        }
      }
    }
  }

  const escapedPayload = escapeXml(payload);
  const titleTag = options.label ? `<title>${escapeXml(options.label)}</title>` : "";
  const shapeAttr = options.rounded ? "" : ` shape-rendering="crispEdges"`;
  const captionTag = hasCaption
    ? `<text x="${viewBoxWidth / 2}" y="${viewBoxWidth + captionUnits * 0.65}" text-anchor="middle" font-family="monospace" font-size="${(captionUnits * 0.52).toFixed(2)}" fill="${darkColor}">${escapeXml(options.caption!)}</text>`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxWidth} ${viewBoxHeight}" width="${size}" height="${svgHeight}"${shapeAttr} role="img" data-qr-payload="${escapedPayload}">`,
    titleTag,
    `<rect width="100%" height="100%" fill="${lightColor}"/>`,
    `<path d="${pathData}" fill="${darkColor}"/>`,
    captionTag,
    `</svg>`,
  ]
    .filter(Boolean)
    .join("");
}

/**
 * Generates a `data:image/svg+xml;base64,...` data URI for embedding in `<img>` or printable sheets.
 */
export function generateQrDataUrl(payload: string, options: QrSvgOptions = {}): string {
  const svg = generateQrSvg(payload, options);
  const bytes = new TextEncoder().encode(svg);
  return `data:image/svg+xml;base64,${uint8ArrayToBase64(bytes)}`;
}

function sanitizeZplFieldData(value: string): string {
  // Strip control characters and ZPL command prefixes (^ and ~) to prevent command injection
  return value.replace(/[\r\n\x00-\x1f\x7f^~]/g, "");
}

/**
 * Generates Zebra Programming Language (ZPL) commands (`^XA...^BQN...^XZ`) for thermal label printers.
 */
export function generateQrZpl(payload: string, options: QrZplOptions = {}): string {
  const magnification = options.magnification ?? 5;
  if (!Number.isInteger(magnification) || magnification < 1 || magnification > 10) {
    throw new VeritagError("ZPL magnification must be an integer between 1 and 10", "INVALID_ZPL_OPTIONS");
  }

  const errorCorrection = options.errorCorrection ?? "M";
  const x = options.x ?? 50;
  const y = options.y ?? 50;
  if (!Number.isFinite(x) || x < 0 || !Number.isFinite(y) || y < 0) {
    throw new VeritagError("ZPL coordinates x and y must be non-negative finite numbers", "INVALID_ZPL_OPTIONS");
  }

  const lines: string[] = ["^XA"];
  if (options.labelWidth !== undefined) {
    lines.push(`^PW${Math.round(options.labelWidth)}`);
  }
  if (options.labelLength !== undefined) {
    lines.push(`^LL${Math.round(options.labelLength)}`);
  }

  const safePayload = sanitizeZplFieldData(payload);
  lines.push(`^FO${Math.round(x)},${Math.round(y)}`);
  lines.push(`^BQN,2,${magnification}`);
  lines.push(`^FD${errorCorrection}A,${safePayload}^FS`);

  if (options.caption) {
    const captionY = Math.round(y) + magnification * 35;
    lines.push(`^FO${Math.round(x)},${captionY}^A0N,28,28^FD${sanitizeZplFieldData(options.caption)}^FS`);
  }

  lines.push("^XZ");
  return lines.join("\n");
}

/**
 * Generates a multi-up printable SVG label sheet containing multiple QR codes arranged in a grid.
 */
export function generateQrLabelSheetSvg(
  items: QrLabelSheetItem[],
  layout: QrLabelSheetLayout = {},
): string {
  const columns = layout.columns ?? 3;
  const cellWidth = layout.cellWidth ?? 180;
  const cellHeight = layout.cellHeight ?? 200;
  const gap = layout.gap ?? 16;
  const padding = layout.padding ?? 20;

  if (!Number.isInteger(columns) || columns < 1) {
    throw new VeritagError("Label sheet columns must be a positive integer", "INVALID_QR_OPTIONS");
  }
  if (!Number.isFinite(cellWidth) || cellWidth <= 0 || !Number.isFinite(cellHeight) || cellHeight <= 0) {
    throw new VeritagError("Label sheet cellWidth and cellHeight must be positive numbers", "INVALID_QR_OPTIONS");
  }

  const rows = Math.max(1, Math.ceil(items.length / columns));
  const sheetWidth = padding * 2 + columns * cellWidth + Math.max(0, columns - 1) * gap;
  const sheetHeight = padding * 2 + rows * cellHeight + Math.max(0, rows - 1) * gap;
  const qrSize = Math.min(cellWidth, cellHeight);

  const cells = items.map((item, idx) => {
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    const x = padding + col * (cellWidth + gap);
    const y = padding + row * (cellHeight + gap);
    const innerSvg = generateQrSvg(item.payload, {
      ...layout.qrOptions,
      size: qrSize,
      caption: item.caption,
      label: item.label,
    });
    const positionedSvg = innerSvg.replace(
      "<svg ",
      `<svg x="${x}" y="${y}" `,
    );
    return `<g data-label-index="${idx}">${positionedSvg}</g>`;
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheetWidth} ${sheetHeight}" width="${sheetWidth}" height="${sheetHeight}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    ...cells,
    `</svg>`,
  ].join("");
}
