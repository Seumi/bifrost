import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import * as zlib from "node:zlib";

export interface SubframeInspectOptions {
  directory: string;
  recursive?: boolean;
  filePattern?: string;
  maxFiles?: number;
  excludeCalibration?: boolean;
  maxStarsPerFrame?: number;
  maxFwhmPx?: number;
  maxEccentricity?: number;
  minStars?: number;
  minStarRatio?: number;
  fwhmSigmaThreshold?: number;
  bgSigmaThreshold?: number;
  moveRejectedTo?: string;
  applyQuarantine?: boolean;
  concurrency?: number;
}

export interface SubframeMeasurement {
  filePath: string;
  relativePath: string;
  fileName: string;
  format: "fits" | "xisf";
  bytes: number;
  ok: boolean;
  error?: string;
  width?: number;
  height?: number;
  channels?: number;
  isCfa?: boolean;
  bayerPattern?: string | null;
  filter: string;
  object?: string | null;
  exposureSec?: number | null;
  dateObs?: string | null;
  ccdTempC?: number | null;
  gain?: number | null;
  airmass?: number | null;
  altitudeDeg?: number | null;
  imageType?: string | null;
  backgroundMedian?: number;
  backgroundAdu?: number;
  noiseSigma?: number;
  starCount?: number;
  measuredStars?: number;
  fwhmMedianPx?: number | null;
  fwhmP90Px?: number | null;
  eccentricityMedian?: number | null;
  roundnessMedian?: number | null;
  trailingAngleDeg?: number | null;
  snrProxy?: number;
  weight?: number;
  accepted: boolean;
  reasons: string[];
}

export interface FilterGroupSummary {
  filter: string;
  totalFrames: number;
  acceptedFrames: number;
  rejectedFrames: number;
  totalExposureSec: number;
  acceptedExposureSec: number;
  fwhmMedianPx: number | null;
  fwhmMadPx: number | null;
  eccentricityMedian: number | null;
  backgroundMedian: number | null;
  backgroundMad: number | null;
  starCountMedian: number | null;
  reasonCounts: Record<string, number>;
}

export interface SubframeInspectReport {
  directory: string;
  scannedFiles: number;
  analyzedFrames: number;
  skippedCalibrationFiles: number;
  acceptedFrames: number;
  rejectedFrames: number;
  elapsedMs: number;
  thresholds: {
    maxFwhmPx: number | null;
    maxEccentricity: number;
    minStars: number;
    minStarRatio: number;
    fwhmSigmaThreshold: number;
    bgSigmaThreshold: number;
  };
  byFilter: FilterGroupSummary[];
  rejected: Array<{
    fileName: string;
    relativePath: string;
    filter: string;
    reasons: string[];
    fwhmMedianPx: number | null;
    eccentricityMedian: number | null;
    starCount: number | null;
    backgroundMedian: number | null;
    weight: number | null;
  }>;
  quarantine?: {
    applied: boolean;
    targetDirectory: string;
    movedCount: number;
    wouldMoveCount: number;
    moved: Array<{ from: string; to: string; reasons: string[] }>;
    errors: Array<{ filePath: string; message: string }>;
  };
  frames: SubframeMeasurement[];
}

interface DecodedImage {
  format: "fits" | "xisf";
  width: number;
  height: number;
  channels: number;
  isCfa: boolean;
  bayerPattern: string | null;
  /** Luminance / green float32 plane normalized to [0, 1]. If isCfa, subgrid is (subW x subH) with pixelPitch = 2. */
  plane: Float32Array;
  planeW: number;
  planeH: number;
  pixelPitch: number;
  aduScale: number;
  keywords: Record<string, string | number | boolean>;
}

const IMAGE_EXTS = new Set([".fit", ".fits", ".fts", ".xisf"]);

function roundN(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function globToRegex(pattern: string): RegExp {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${esc}$`, "i");
}

function medianOf(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : 0.5 * (s[mid - 1]! + s[mid]!);
}

function percentileOf(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(s.length - 1, Math.floor((s.length - 1) * q)));
  return s[idx]!;
}

function madSigmaOf(arr: number[], med?: number): number {
  if (arr.length < 2) return 0;
  const m = med ?? medianOf(arr);
  const dev = arr.map((v) => Math.abs(v - m));
  return medianOf(dev) * 1.4826;
}

function normalizeFilterName(raw: unknown, fileName: string): string {
  if (typeof raw === "string" && raw.trim()) {
    const s = raw.trim().replace(/^['"]|['"]$/g, "").trim();
    if (s) return s;
  }
  const m = fileName.match(/(?:^|[_-])(?:FILTER[_-]?)?(Ha|Halpha|H-alpha|OIII|O3|SII|S2|Lum|L|Red|R|Green|G|Blue|B|Duo|Dual|NoFilter|OSC)(?:[_.-]|$)/i);
  if (m && m[1]) return m[1];
  return "Unknown";
}

function getStringKw(kw: Record<string, string | number | boolean>, keys: string[]): string | null {
  for (const k of keys) {
    const v = kw[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function getNumberKw(kw: Record<string, string | number | boolean>, keys: string[]): number | null {
  for (const k of keys) {
    const v = kw[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function isCalibrationFrame(fileName: string, kw: Record<string, string | number | boolean>): boolean {
  const imgType = (getStringKw(kw, ["IMAGETYP", "FRAMETYP", "OBSTYPE"]) ?? "").toUpperCase();
  if (imgType.includes("DARK") || imgType.includes("BIAS") || imgType.includes("FLAT") || imgType.includes("MASTER")) {
    return true;
  }
  const lower = fileName.toLowerCase();
  if (/^(master|dark|bias|flat|superbias)[_.-]/.test(lower)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Built-in FITS Reader (BITPIX 8, 16, 32, -32, -64; big-endian; multi-HDU)
// ---------------------------------------------------------------------------

function parseFitsCardValue(raw: string): string | number | boolean {
  const s = raw.trim();
  if (s.startsWith("'")) {
    const endIdx = s.indexOf("'", 1);
    const val = endIdx > 0 ? s.slice(1, endIdx) : s.slice(1);
    return val.trim();
  }
  const slash = s.indexOf("/");
  const token = (slash >= 0 ? s.slice(0, slash) : s).trim();
  if (token === "T") return true;
  if (token === "F") return false;
  const num = Number(token);
  if (token.length > 0 && Number.isFinite(num)) return num;
  return token;
}

function parseFitsBuffer(buf: Buffer): DecodedImage {
  if (buf.length < 2880) throw new Error("File too small to be a valid FITS image");
  let offset = 0;
  let keywords: Record<string, string | number | boolean> = {};
  let foundImageHdu = false;
  let dataOffset = 0;

  while (offset + 2880 <= buf.length) {
    const hduKw: Record<string, string | number | boolean> = {};
    let endFound = false;
    let hduHeaderEnd = offset;
    while (hduHeaderEnd + 2880 <= buf.length) {
      for (let i = 0; i < 36; ++i) {
        const card = buf.toString("latin1", hduHeaderEnd + i * 80, hduHeaderEnd + (i + 1) * 80);
        const key = card.slice(0, 8).trim().toUpperCase();
        if (key === "END") {
          endFound = true;
          break;
        }
        if (!key || key === "COMMENT" || key === "HISTORY" || card[8] !== "=") continue;
        hduKw[key] = parseFitsCardValue(card.slice(9));
      }
      hduHeaderEnd += 2880;
      if (endFound) break;
    }
    if (!endFound) throw new Error("Malformed FITS header (missing END card)");
    keywords = { ...keywords, ...hduKw };

    const naxis = Number(hduKw.NAXIS ?? 0);
    const bitpix = Number(hduKw.BITPIX ?? 0);
    const xtension = String(hduKw.XTENSION ?? "").toUpperCase();

    if (naxis >= 2 && (!xtension || xtension === "IMAGE")) {
      foundImageHdu = true;
      dataOffset = hduHeaderEnd;
      break;
    }

    // Advance past non-image HDU data payload (rounded up to 2880-byte FITS block)
    let elemCount = naxis > 0 ? 1 : 0;
    for (let ax = 1; ax <= naxis; ++ax) {
      elemCount *= Math.max(0, Number(hduKw[`NAXIS${ax}`] ?? 0));
    }
    const pcount = Number(hduKw.PCOUNT ?? 0);
    const gcount = Number(hduKw.GCOUNT ?? 1);
    const dataBytes = (Math.abs(bitpix) / 8) * gcount * (elemCount + pcount);
    const padded = Math.ceil(dataBytes / 2880) * 2880;
    offset = hduHeaderEnd + padded;
  }

  if (!foundImageHdu) {
    if (String(keywords.XTENSION ?? "").toUpperCase() === "BINTABLE" || keywords.ZIMAGE === true) {
      throw new Error("Tile-compressed FITS (BINTABLE/RICE .fits.fz) is not supported directly; decompress first");
    }
    throw new Error("No 2D/3D image HDU found in FITS file");
  }

  const width = Math.trunc(Number(keywords.NAXIS1 ?? 0));
  const height = Math.trunc(Number(keywords.NAXIS2 ?? 0));
  const channels = Number(keywords.NAXIS ?? 2) >= 3 ? Math.max(1, Math.trunc(Number(keywords.NAXIS3 ?? 1))) : 1;
  const bitpix = Math.trunc(Number(keywords.BITPIX ?? 16));
  const bscale = Number(keywords.BSCALE ?? 1);
  const bzero = Number(keywords.BZERO ?? 0);
  if (width < 16 || height < 16) throw new Error(`Invalid FITS dimensions ${width}x${height}`);

  const bytesPerSample = Math.abs(bitpix) / 8;
  const planePixels = width * height;
  const requiredBytes = dataOffset + planePixels * channels * bytesPerSample;
  if (requiredBytes > buf.length) {
    throw new Error(`Truncated FITS pixel payload (need ${requiredBytes} bytes, file has ${buf.length})`);
  }

  const bayerPat = getStringKw(keywords, ["BAYERPAT", "COLORTYP", "CFAIMAGE"]);
  const isCfa = channels === 1 && Boolean(bayerPat && /^[RGB]{4}$/i.test(bayerPat.replace(/[^RGB]/gi, "")));

  // Normalize scale: 16-bit FITS -> /65535, 8-bit -> /255, 32-bit int -> /65535 if max<=65535 else /4294967295, float -> 1 (or auto-rescaled if ADU-scaled)
  let aduScale = 1.0;
  if (bitpix === 8) aduScale = 255.0;
  else if (bitpix === 16) aduScale = 65535.0;
  else if (bitpix === 32) aduScale = 4294967295.0;

  const readSample = (bytePos: number): number => {
    let raw: number;
    switch (bitpix) {
      case 8: raw = buf.readUInt8(bytePos); break;
      case 16: raw = buf.readInt16BE(bytePos); break;
      case 32: raw = buf.readInt32BE(bytePos); break;
      case -32: raw = buf.readFloatBE(bytePos); break;
      case -64: raw = buf.readDoubleBE(bytePos); break;
      default: throw new Error(`Unsupported FITS BITPIX=${bitpix}`);
    }
    const phys = raw * bscale + bzero;
    return Number.isFinite(phys) ? phys : 0;
  };

  // For float FITS stored in ADU (e.g. [0..65535]), probe a small sample to detect ADU scale
  if (bitpix < 0) {
    let probeMax = 0;
    const step = Math.max(1, Math.floor(planePixels / 4096));
    for (let i = 0; i < planePixels; i += step) {
      const v = readSample(dataOffset + i * bytesPerSample);
      if (v > probeMax) probeMax = v;
    }
    if (probeMax > 10.0) aduScale = probeMax > 70000 ? probeMax : 65535.0;
  }

  const invScale = 1.0 / aduScale;

  if (isCfa) {
    // Pick one clean green sub-pixel per 2x2 Bayer cell to avoid checkerboard star distortion
    const pat = (bayerPat ?? "RGGB").toUpperCase().replace(/[^RGB]/g, "");
    const gIdx = pat.indexOf("G");
    const gxOff = gIdx >= 0 ? (gIdx % 2) : 1;
    const gyOff = gIdx >= 0 ? Math.floor(gIdx / 2) : 0;
    const sw = width >> 1;
    const sh = height >> 1;
    const plane = new Float32Array(sw * sh);
    for (let y = 0; y < sh; ++y) {
      const sy = (y << 1) + gyOff;
      const rowBase = dataOffset + sy * width * bytesPerSample;
      const outRow = y * sw;
      for (let x = 0; x < sw; ++x) {
        const sx = (x << 1) + gxOff;
        const v = readSample(rowBase + sx * bytesPerSample) * invScale;
        plane[outRow + x] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
    }
    return {
      format: "fits",
      width,
      height,
      channels,
      isCfa: true,
      bayerPattern: pat,
      plane,
      planeW: sw,
      planeH: sh,
      pixelPitch: 2,
      aduScale,
      keywords,
    };
  }

  // Mono or 3-channel planar FITS (for RGB FITS, channel 1 = Green gives sharpest PSF and lowest chromatic dispersion)
  const plane = new Float32Array(planePixels);
  const targetCh = channels >= 3 ? 1 : 0;
  const chOffset = dataOffset + targetCh * planePixels * bytesPerSample;
  for (let i = 0; i < planePixels; ++i) {
    const v = readSample(chOffset + i * bytesPerSample) * invScale;
    plane[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return {
    format: "fits",
    width,
    height,
    channels,
    isCfa: false,
    bayerPattern: null,
    plane,
    planeW: width,
    planeH: height,
    pixelPitch: 1,
    aduScale,
    keywords,
  };
}

// ---------------------------------------------------------------------------
// Built-in XISF Reader (XISF0100; uncompressed, zlib, zlib+sh, zstd, zstd+sh)
// ---------------------------------------------------------------------------

function unshuffleBytes(shuffled: Buffer, itemSize: number): Buffer {
  if (itemSize <= 1) return shuffled;
  const total = shuffled.length;
  const count = Math.floor(total / itemSize);
  const out = Buffer.allocUnsafe(total);
  for (let b = 0; b < itemSize; ++b) {
    const srcBase = b * count;
    for (let i = 0; i < count; ++i) {
      out[i * itemSize + b] = shuffled[srcBase + i]!;
    }
  }
  const rem = count * itemSize;
  for (let i = rem; i < total; ++i) out[i] = shuffled[i]!;
  return out;
}

function parseXmlAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]!] = m[2]!;
  }
  return attrs;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseXisfBuffer(buf: Buffer): DecodedImage {
  if (buf.length < 16 || buf.toString("ascii", 0, 8) !== "XISF0100") {
    throw new Error("Invalid XISF signature (expected XISF0100)");
  }
  const headerLen = buf.readUInt32LE(8);
  if (16 + headerLen > buf.length) throw new Error("Truncated XISF XML header");
  const xml = buf.toString("utf8", 16, 16 + headerLen);

  const imgMatch = xml.match(/<Image\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Image>)/);
  if (!imgMatch) throw new Error("No <Image> block found in XISF header");
  const attrs = parseXmlAttrs(imgMatch[1] ?? "");
  const innerXml = imgMatch[2] ?? "";

  const geom = (attrs.geometry ?? "").split(":").map((s) => Number(s));
  if (geom.length < 2 || !Number.isFinite(geom[0]) || !Number.isFinite(geom[1])) {
    throw new Error(`Invalid XISF geometry: ${attrs.geometry ?? "(missing)"}`);
  }
  const width = Math.trunc(geom[0]!);
  const height = Math.trunc(geom[1]!);
  const channels = geom.length >= 3 && Number.isFinite(geom[2]) ? Math.max(1, Math.trunc(geom[2]!)) : 1;
  const sampleFormat = (attrs.sampleFormat ?? "Float32").trim();
  const byteOrder = (attrs.byteOrder ?? "little").toLowerCase();
  const pixelStorage = (attrs.pixelStorage ?? "Planar").toLowerCase();
  const location = attrs.location ?? "";
  const compression = attrs.compression ?? "";

  const keywords: Record<string, string | number | boolean> = {};
  const kwRe = /<FITSKeyword\b([^>]*?)\/>/g;
  let km: RegExpExecArray | null;
  const kwScope = innerXml || xml;
  while ((km = kwRe.exec(kwScope)) !== null) {
    const ka = parseXmlAttrs(km[1] ?? "");
    const k = (ka.name ?? "").trim().toUpperCase();
    if (!k || k === "COMMENT" || k === "HISTORY") continue;
    const rawVal = decodeXmlEntities(ka.value ?? "");
    keywords[k] = parseFitsCardValue(rawVal);
  }

  let rawData: Buffer;
  if (location.startsWith("attachment:")) {
    const parts = location.split(":");
    const pos = Number(parts[1]);
    const size = Number(parts[2]);
    if (!Number.isFinite(pos) || !Number.isFinite(size) || pos + size > buf.length) {
      throw new Error(`Invalid XISF attachment range: ${location}`);
    }
    rawData = buf.subarray(pos, pos + size);
  } else if (location.startsWith("inline:")) {
    const dataTag = innerXml.match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/);
    if (!dataTag) throw new Error("XISF inline data block missing");
    rawData = Buffer.from(dataTag[1]!.replace(/\s+/g, ""), "base64");
  } else {
    throw new Error(`Unsupported XISF data location: ${location}`);
  }

  if (compression) {
    const parts = compression.split(":");
    const codec = (parts[0] ?? "").toLowerCase();
    const itemSize = parts[2] ? Math.max(1, Number(parts[2])) : 1;
    if (codec === "zlib" || codec === "zlib+sh") {
      rawData = zlib.inflateSync(rawData);
      if (codec === "zlib+sh") rawData = unshuffleBytes(rawData, itemSize);
    } else if (codec === "zstd" || codec === "zstd+sh") {
      const zstdFn = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
      if (typeof zstdFn !== "function") {
        throw new Error("XISF uses zstd compression which requires Node.js >= 22.15");
      }
      rawData = zstdFn(rawData);
      if (codec === "zstd+sh") rawData = unshuffleBytes(rawData, itemSize);
    } else {
      throw new Error(`Unsupported XISF compression codec '${codec}' (supported: none, zlib, zlib+sh, zstd, zstd+sh)`);
    }
  }

  let bytesPerSample = 4;
  let aduScale = 1.0;
  if (sampleFormat === "UInt8") { bytesPerSample = 1; aduScale = 255.0; }
  else if (sampleFormat === "UInt16") { bytesPerSample = 2; aduScale = 65535.0; }
  else if (sampleFormat === "UInt32") { bytesPerSample = 4; aduScale = 4294967295.0; }
  else if (sampleFormat === "Float32") { bytesPerSample = 4; aduScale = 1.0; }
  else if (sampleFormat === "Float64") { bytesPerSample = 8; aduScale = 1.0; }
  else throw new Error(`Unsupported XISF sampleFormat '${sampleFormat}'`);

  const planePixels = width * height;
  if (rawData.length < planePixels * channels * bytesPerSample) {
    throw new Error(`XISF decoded pixel buffer too short (${rawData.length} < ${planePixels * channels * bytesPerSample})`);
  }

  const isLE = byteOrder !== "big";
  const readSample = (bytePos: number): number => {
    let v: number;
    if (sampleFormat === "UInt8") v = rawData.readUInt8(bytePos) / 255.0;
    else if (sampleFormat === "UInt16") v = (isLE ? rawData.readUInt16LE(bytePos) : rawData.readUInt16BE(bytePos)) / 65535.0;
    else if (sampleFormat === "UInt32") v = (isLE ? rawData.readUInt32LE(bytePos) : rawData.readUInt32BE(bytePos)) / 4294967295.0;
    else if (sampleFormat === "Float32") v = isLE ? rawData.readFloatLE(bytePos) : rawData.readFloatBE(bytePos);
    else v = isLE ? rawData.readDoubleLE(bytePos) : rawData.readDoubleBE(bytePos);
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  };

  const bayerPat = getStringKw(keywords, ["BAYERPAT", "COLORTYP", "CFAIMAGE"]);
  const isCfa = channels === 1 && Boolean(bayerPat && /^[RGB]{4}$/i.test(bayerPat.replace(/[^RGB]/gi, "")));

  if (isCfa) {
    const pat = (bayerPat ?? "RGGB").toUpperCase().replace(/[^RGB]/g, "");
    const gIdx = pat.indexOf("G");
    const gxOff = gIdx >= 0 ? (gIdx % 2) : 1;
    const gyOff = gIdx >= 0 ? Math.floor(gIdx / 2) : 0;
    const sw = width >> 1;
    const sh = height >> 1;
    const plane = new Float32Array(sw * sh);
    for (let y = 0; y < sh; ++y) {
      const sy = (y << 1) + gyOff;
      const rowBase = sy * width * bytesPerSample;
      const outRow = y * sw;
      for (let x = 0; x < sw; ++x) {
        plane[outRow + x] = readSample(rowBase + ((x << 1) + gxOff) * bytesPerSample);
      }
    }
    return {
      format: "xisf",
      width,
      height,
      channels,
      isCfa: true,
      bayerPattern: pat,
      plane,
      planeW: sw,
      planeH: sh,
      pixelPitch: 2,
      aduScale,
      keywords,
    };
  }

  const plane = new Float32Array(planePixels);
  if (pixelStorage === "normal" && channels >= 3) {
    const stride = channels * bytesPerSample;
    for (let i = 0; i < planePixels; ++i) {
      plane[i] = readSample(i * stride + bytesPerSample); // Green channel
    }
  } else {
    const targetCh = channels >= 3 ? 1 : 0;
    const chOffset = targetCh * planePixels * bytesPerSample;
    for (let i = 0; i < planePixels; ++i) {
      plane[i] = readSample(chOffset + i * bytesPerSample);
    }
  }

  return {
    format: "xisf",
    width,
    height,
    channels,
    isCfa: false,
    bayerPattern: null,
    plane,
    planeW: width,
    planeH: height,
    pixelPitch: 1,
    aduScale,
    keywords,
  };
}

// ---------------------------------------------------------------------------
// Fast 2D Background & Second-Moment Star PSF Analyzer
// ---------------------------------------------------------------------------

interface FramePsfStats {
  backgroundMedian: number;
  noiseSigma: number;
  starCount: number;
  measuredStars: number;
  fwhmMedianPx: number | null;
  fwhmP90Px: number | null;
  eccentricityMedian: number | null;
  roundnessMedian: number | null;
  trailingAngleDeg: number | null;
  snrProxy: number;
}

function measurePlaneStats(plane: Float32Array, W: number, H: number, pixelPitch: number, maxStars: number): FramePsfStats {
  const N = W * H;
  // 1. Fast 65536-bin histogram on strided grid (<= 300k samples) for exact background median + MAD
  const stride = Math.max(1, Math.floor(Math.sqrt(N / 260000)));
  const K = 65536;
  const hist = new Uint32Array(K);
  let sampleCount = 0;
  for (let y = 0; y < H; y += stride) {
    const row = y * W;
    for (let x = 0; x < W; x += stride) {
      const v = plane[row + x]!;
      const b = v <= 0 ? 0 : v >= 1 ? K - 1 : Math.floor(v * (K - 1) + 0.5);
      hist[b]!++;
      sampleCount++;
    }
  }
  const half = sampleCount >> 1;
  let acc = 0;
  let medBin = 0;
  for (let b = 0; b < K; ++b) {
    acc += hist[b]!;
    if (acc > half) { medBin = b; break; }
  }
  const bgMedian = medBin / (K - 1);

  const devHist = new Uint32Array(K);
  for (let b = 0; b < K; ++b) {
    const cnt = hist[b]!;
    if (cnt === 0) continue;
    const d = Math.abs(b - medBin);
    devHist[d]! += cnt;
  }
  acc = 0;
  let madBin = 0;
  for (let d = 0; d < K; ++d) {
    acc += devHist[d]!;
    if (acc > half) { madBin = d; break; }
  }
  const noiseSigma = Math.max(1e-6, (madBin / (K - 1)) * 1.4826);

  // 2. Local peak detection (full-resolution on plane; single threshold branch skips 99.7% of sky)
  const margin = Math.max(10, Math.min(24, Math.floor(Math.min(W, H) * 0.04)));
  const findPeaks = (kSigma: number): Array<{ x: number; y: number; v: number }> => {
    const thresh = bgMedian + kSigma * noiseSigma;
    const satLimit = 0.96;
    const peaks: Array<{ x: number; y: number; v: number }> = [];
    for (let y = margin; y < H - margin; ++y) {
      const row = y * W;
      for (let x = margin; x < W - margin; ++x) {
        const v = plane[row + x]!;
        if (v <= thresh || v >= satLimit) continue;
        // Fast 4-neighbor & diagonal 8-neighbor check
        if (
          v < plane[row + x - 1]! || v <= plane[row + x + 1]! ||
          v < plane[row - W + x]! || v <= plane[row + W + x]! ||
          v < plane[row - W + x - 1]! || v < plane[row - W + x + 1]! ||
          v <= plane[row + W + x - 1]! || v <= plane[row + W + x + 1]!
        ) continue;
        // Reject single-pixel hot pixels / cosmic rays: 4-neighbor average must exceed background + 1.5 sigma
        const n4 = 0.25 * (plane[row + x - 1]! + plane[row + x + 1]! + plane[row - W + x]! + plane[row + W + x]!);
        if (n4 - bgMedian < Math.max(1.5 * noiseSigma, 0.08 * (v - bgMedian))) continue;
        peaks.push({ x, y, v });
        if (peaks.length >= 4000) return peaks;
      }
    }
    return peaks;
  };

  let rawPeaks = findPeaks(8.0);
  if (rawPeaks.length < 20) rawPeaks = findPeaks(5.0);
  rawPeaks.sort((a, b) => b.v - a.v);

  // Deduplicate peaks within 10px (plane coords)
  const minDistSq = 10 * 10;
  const dedup: Array<{ x: number; y: number; v: number }> = [];
  for (const p of rawPeaks) {
    let close = false;
    for (let j = 0; j < dedup.length; ++j) {
      const dx = p.x - dedup[j]!.x;
      const dy = p.y - dedup[j]!.y;
      if (dx * dx + dy * dy < minDistSq) { close = true; break; }
    }
    if (!close) {
      dedup.push(p);
      if (dedup.length >= Math.max(maxStars * 2, 400)) break;
    }
  }

  // 3. Measure second-moment FWHM, eccentricity, roundness, and trailing angle on unsaturated stars
  const rOuter = 8;
  const rInner = 5;
  const fwhms: number[] = [];
  const eccs: number[] = [];
  const rounds: number[] = [];
  const fluxSnrs: number[] = [];
  let sumSin2 = 0;
  let sumCos2 = 0;
  let validStars = 0;

  const ringBuf: number[] = [];
  for (let i = 0; i < dedup.length && fwhms.length < maxStars; ++i) {
    const { x: px, y: py, v: peakV } = dedup[i]!;
    if (px < rOuter || py < rOuter || px >= W - rOuter || py >= H - rOuter) continue;

    // Local annulus background [r=6.5..8.5]
    ringBuf.length = 0;
    for (let dy = -rOuter; dy <= rOuter; ++dy) {
      const rOff = (py + dy) * W + px;
      for (let dx = -rOuter; dx <= rOuter; ++dx) {
        const d2 = dx * dx + dy * dy;
        if (d2 >= 42 && d2 <= 72) ringBuf.push(plane[rOff + dx]!);
      }
    }
    const localBg = ringBuf.length > 8 ? medianOf(ringBuf) : bgMedian;
    const peakExcess = peakV - localBg;
    if (peakExcess < 4.0 * noiseSigma) continue;

    // Half-max / flux-weighted centroid & second moments inside r <= rInner
    const weightFloor = Math.max(1.5 * noiseSigma, 0.12 * peakExcess);
    let sw = 0;
    let sx = 0;
    let sy = 0;
    for (let dy = -rInner; dy <= rInner; ++dy) {
      const rOff = (py + dy) * W + px;
      for (let dx = -rInner; dx <= rInner; ++dx) {
        if (dx * dx + dy * dy > rInner * rInner) continue;
        const ex = plane[rOff + dx]! - localBg;
        if (ex > weightFloor) {
          sw += ex;
          sx += ex * dx;
          sy += ex * dy;
        }
      }
    }
    if (sw <= 0) continue;
    const cx = sx / sw;
    const cy = sy / sw;

    let mxx = 0;
    let myy = 0;
    let mxy = 0;
    let pixCnt = 0;
    for (let dy = -rInner; dy <= rInner; ++dy) {
      const rOff = (py + dy) * W + px;
      for (let dx = -rInner; dx <= rInner; ++dx) {
        if (dx * dx + dy * dy > rInner * rInner) continue;
        const ex = plane[rOff + dx]! - localBg;
        if (ex > weightFloor) {
          const ux = dx - cx;
          const uy = dy - cy;
          mxx += ex * ux * ux;
          myy += ex * uy * uy;
          mxy += ex * ux * uy;
          pixCnt++;
        }
      }
    }
    if (pixCnt < 4) continue;
    mxx /= sw;
    myy /= sw;
    mxy /= sw;
    const trace = mxx + myy;
    const diff = mxx - myy;
    const disc = Math.sqrt(Math.max(0, diff * diff + 4 * mxy * mxy));
    const l1 = Math.max(1e-6, 0.5 * (trace + disc));
    const l2 = Math.max(1e-6, 0.5 * (trace - disc));
    // Correct slight truncation bias from weightFloor (~1.08x for Moffat/Gaussian wings above 12% peak)
    const fwhmSub = 2.35482 * Math.sqrt(0.5 * (l1 + l2)) * 1.08;
    const fwhmPx = fwhmSub * pixelPitch;
    if (fwhmPx < 1.15 * pixelPitch || fwhmPx > 28.0) continue;

    const ratio = Math.min(1, l2 / l1);
    const ecc = Math.sqrt(Math.max(0, 1 - ratio));
    const rnd = Math.sqrt(ratio);
    const theta = 0.5 * Math.atan2(2 * mxy, mxx - myy);

    fwhms.push(fwhmPx);
    eccs.push(ecc);
    rounds.push(rnd);
    fluxSnrs.push(peakExcess / noiseSigma);
    sumSin2 += ecc * Math.sin(2 * theta);
    sumCos2 += ecc * Math.cos(2 * theta);
    validStars++;
  }

  let trailingAngleDeg: number | null = null;
  if (validStars >= 3 && (sumSin2 * sumSin2 + sumCos2 * sumCos2) > 1e-6) {
    let ang = 0.5 * Math.atan2(sumSin2, sumCos2) * (180 / Math.PI);
    if (ang < 0) ang += 180;
    trailingAngleDeg = roundN(ang, 1);
  }

  return {
    backgroundMedian: roundN(bgMedian, 6),
    noiseSigma: roundN(noiseSigma, 6),
    starCount: dedup.length,
    measuredStars: validStars,
    fwhmMedianPx: validStars > 0 ? roundN(medianOf(fwhms), 3) : null,
    fwhmP90Px: validStars > 0 ? roundN(percentileOf(fwhms, 0.9), 3) : null,
    eccentricityMedian: validStars > 0 ? roundN(medianOf(eccs), 3) : null,
    roundnessMedian: validStars > 0 ? roundN(medianOf(rounds), 3) : null,
    trailingAngleDeg,
    snrProxy: validStars > 0 ? roundN(medianOf(fluxSnrs), 2) : 0,
  };
}

// ---------------------------------------------------------------------------
// File Discovery & Quarantine Helpers
// ---------------------------------------------------------------------------

async function collectFiles(dir: string, recursive: boolean, patternRe: RegExp | null, maxFiles: number): Promise<string[]> {
  const out: string[] = [];
  const walk = async (cur: string): Promise<void> => {
    if (out.length >= maxFiles) return;
    const entries = await readdir(cur, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.name.startsWith(".")) continue;
      const full = join(cur, ent.name);
      if (ent.isDirectory()) {
        if (recursive) await walk(full);
      } else if (ent.isFile()) {
        const ext = extname(ent.name).toLowerCase();
        if (!IMAGE_EXTS.has(ext)) continue;
        if (patternRe && !patternRe.test(ent.name)) continue;
        out.push(full);
      }
    }
  };
  await walk(dir);
  return out;
}

async function moveFileSafe(src: string, destDir: string): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const base = basename(src);
  const ext = extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let target = join(destDir, base);
  for (let n = 1; n < 1000; ++n) {
    try {
      await stat(target);
      target = join(destDir, `${stem}_${n}${ext}`);
    } catch {
      break;
    }
  }
  try {
    await rename(src, target);
  } catch (err) {
    if (err && typeof err === "object" && (err as NodeJS.ErrnoException).code === "EXDEV") {
      await copyFile(src, target);
      await unlink(src);
    } else {
      throw err;
    }
  }
  return target;
}

async function peekHeaderOnly(filePath: string): Promise<Buffer> {
  return await new Promise<Buffer>((res, rej) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const stream = createReadStream(filePath, { start: 0, end: 65535 });
    stream.on("data", (c: Buffer | string) => {
      const b = typeof c === "string" ? Buffer.from(c) : c;
      chunks.push(b);
      total += b.length;
    });
    stream.on("end", () => res(Buffer.concat(chunks, total)));
    stream.on("error", rej);
  });
}

// ---------------------------------------------------------------------------
// Public Entrypoint: inspectSubframes
// ---------------------------------------------------------------------------

export async function inspectSubframes(options: SubframeInspectOptions): Promise<SubframeInspectReport> {
  const t0 = Date.now();
  const rootDir = resolve(options.directory);
  const rootInfo = await stat(rootDir);
  if (!rootInfo.isDirectory()) throw new Error(`Not a directory: ${rootDir}`);

  const recursive = Boolean(options.recursive ?? false);
  const maxFiles = Math.max(1, Math.min(2000, options.maxFiles ?? 500));
  const excludeCalibration = options.excludeCalibration ?? true;
  const maxStarsPerFrame = Math.max(20, Math.min(1000, options.maxStarsPerFrame ?? 200));
  const maxFwhmPx = options.maxFwhmPx ?? null;
  const maxEccentricity = options.maxEccentricity ?? 0.58;
  const minStars = options.minStars ?? 10;
  const minStarRatio = options.minStarRatio ?? 0.55;
  const fwhmSigmaThreshold = options.fwhmSigmaThreshold ?? 3.0;
  const bgSigmaThreshold = options.bgSigmaThreshold ?? 4.0;
  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? 4));
  const patternRe = options.filePattern ? globToRegex(options.filePattern) : null;

  const files = await collectFiles(rootDir, recursive, patternRe, maxFiles);
  let skippedCalibrationFiles = 0;

  // Bounded-concurrency worker pool to keep memory footprint modest on 300+ 26MP subframes
  const rawResults: Array<SubframeMeasurement | null> = new Array(files.length).fill(null);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const idx = cursor++;
      if (idx >= files.length) break;
      const fp = files[idx]!;
      const fileName = basename(fp);
      const rel = relative(rootDir, fp);
      const ext = extname(fp).toLowerCase();
      const format: "fits" | "xisf" = ext === ".xisf" ? "xisf" : "fits";
      try {
        const st = await stat(fp);
        if (excludeCalibration && /^(master|dark|bias|flat|superbias)[_.-]/i.test(fileName)) {
          skippedCalibrationFiles++;
          continue;
        }
        // Quick header peek to skip calibration frames before reading full pixel payload
        if (excludeCalibration) {
          const head = await peekHeaderOnly(fp);
          if (format === "fits" && head.length >= 2880) {
            const headTxt = head.toString("latin1", 0, Math.min(head.length, 11520));
            const m = headTxt.match(/IMAGETYP\s*=\s*'([^']*)'/i);
            if (m && m[1] && /(DARK|BIAS|FLAT|MASTER)/i.test(m[1])) {
              skippedCalibrationFiles++;
              continue;
            }
          } else if (format === "xisf" && head.length >= 64 && head.toString("ascii", 0, 8) === "XISF0100") {
            const headTxt = head.toString("utf8", 16, Math.min(head.length, 32768));
            const m = headTxt.match(/name="IMAGETYP"[^>]*value="([^"]*)"/i);
            if (m && m[1] && /(DARK|BIAS|FLAT|MASTER)/i.test(m[1])) {
              skippedCalibrationFiles++;
              continue;
            }
          }
        }

        const buf = await readFile(fp);
        const decoded = format === "xisf" ? parseXisfBuffer(buf) : parseFitsBuffer(buf);
        if (excludeCalibration && isCalibrationFrame(fileName, decoded.keywords)) {
          skippedCalibrationFiles++;
          continue;
        }

        const psf = measurePlaneStats(decoded.plane, decoded.planeW, decoded.planeH, decoded.pixelPitch, maxStarsPerFrame);
        const filter = normalizeFilterName(decoded.keywords.FILTER ?? decoded.keywords.FILTNAME, fileName);

        rawResults[idx] = {
          filePath: fp,
          relativePath: rel,
          fileName,
          format,
          bytes: st.size,
          ok: true,
          width: decoded.width,
          height: decoded.height,
          channels: decoded.channels,
          isCfa: decoded.isCfa,
          bayerPattern: decoded.bayerPattern,
          filter,
          object: getStringKw(decoded.keywords, ["OBJECT", "TARGET"]),
          exposureSec: getNumberKw(decoded.keywords, ["EXPTIME", "EXPOSURE"]),
          dateObs: getStringKw(decoded.keywords, ["DATE-OBS", "DATE"]),
          ccdTempC: getNumberKw(decoded.keywords, ["CCD-TEMP", "SET-TEMP", "TEMPERAT"]),
          gain: getNumberKw(decoded.keywords, ["GAIN", "EGAIN"]),
          airmass: getNumberKw(decoded.keywords, ["AIRMASS"]),
          altitudeDeg: getNumberKw(decoded.keywords, ["OBJCTALT", "CENTALT", "ALTITUDE"]),
          imageType: getStringKw(decoded.keywords, ["IMAGETYP", "FRAMETYP"]),
          backgroundMedian: psf.backgroundMedian,
          backgroundAdu: roundN(psf.backgroundMedian * decoded.aduScale, 1),
          noiseSigma: psf.noiseSigma,
          starCount: psf.starCount,
          measuredStars: psf.measuredStars,
          fwhmMedianPx: psf.fwhmMedianPx,
          fwhmP90Px: psf.fwhmP90Px,
          eccentricityMedian: psf.eccentricityMedian,
          roundnessMedian: psf.roundnessMedian,
          trailingAngleDeg: psf.trailingAngleDeg,
          snrProxy: psf.snrProxy,
          accepted: true,
          reasons: [],
        };
      } catch (err) {
        rawResults[idx] = {
          filePath: fp,
          relativePath: rel,
          fileName,
          format,
          bytes: 0,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          filter: normalizeFilterName(null, fileName),
          accepted: false,
          reasons: ["read_error"],
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, files.length)) }, () => worker()));
  const frames = rawResults.filter((r): r is SubframeMeasurement => r !== null);

  // Group by filter so narrowband/broadband sessions are always evaluated against their own peers
  const groups = new Map<string, SubframeMeasurement[]>();
  for (const f of frames) {
    const list = groups.get(f.filter) ?? [];
    list.push(f);
    groups.set(f.filter, list);
  }

  const byFilter: FilterGroupSummary[] = [];
  for (const [filterName, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const okList = list.filter((f) => f.ok);
    const fwhms = okList.map((f) => f.fwhmMedianPx).filter((v): v is number => v !== null && v !== undefined);
    const eccs = okList.map((f) => f.eccentricityMedian).filter((v): v is number => v !== null && v !== undefined);
    const bgs = okList.map((f) => f.backgroundMedian).filter((v): v is number => v !== undefined);
    const stars = okList.map((f) => f.starCount).filter((v): v is number => v !== undefined);

    const fwhmBase = fwhms.length > 0 ? medianOf(fwhms) : null;
    const fwhmMad = fwhms.length >= 3 ? madSigmaOf(fwhms, fwhmBase!) : 0;
    const eccBase = eccs.length > 0 ? medianOf(eccs) : null;
    const eccMad = eccs.length >= 3 ? madSigmaOf(eccs, eccBase!) : 0;
    const bgBase = bgs.length > 0 ? medianOf(bgs) : null;
    const bgMad = bgs.length >= 3 ? madSigmaOf(bgs, bgBase!) : 0;
    const starBase = stars.length > 0 ? medianOf(stars) : null;
    const starMax = stars.length > 0 ? Math.max(...stars, 1) : 1;

    const reasonCounts: Record<string, number> = {};
    let totalExp = 0;
    let acceptedExp = 0;

    for (const f of list) {
      totalExp += f.exposureSec ?? 0;
      if (!f.ok) {
        reasonCounts.read_error = (reasonCounts.read_error ?? 0) + 1;
        continue;
      }
      const reasons: string[] = [];

      // 1. Star count / cloud blackout check
      const sc = f.starCount ?? 0;
      const starFloor = starBase !== null ? Math.max(minStars, Math.floor(starBase * minStarRatio)) : minStars;
      if (sc < starFloor) {
        reasons.push("low_stars");
      }

      // 2. Background elevation (clouds, passing haze, twilight, light leak)
      if (bgBase !== null && f.backgroundMedian !== undefined) {
        const bgJump = Math.max(bgSigmaThreshold * bgMad, Math.max(bgBase * 0.35, 0.004));
        if (f.backgroundMedian > bgBase + bgJump) {
          reasons.push("cloud_or_haze");
        } else if (sc < starFloor && f.backgroundMedian > bgBase + Math.max(2.0 * bgMad, bgBase * 0.15)) {
          reasons.push("cloud_or_haze");
        }
      }

      // 3. Defocus / seeing blowout (FWHM)
      if (f.fwhmMedianPx !== null && f.fwhmMedianPx !== undefined) {
        const dynFwhmCap = fwhmBase !== null ? fwhmBase + Math.max(fwhmSigmaThreshold * fwhmMad, fwhmBase * 0.25) : Infinity;
        if ((maxFwhmPx !== null && f.fwhmMedianPx > maxFwhmPx) || (okList.length >= 3 && f.fwhmMedianPx > dynFwhmCap)) {
          reasons.push("high_fwhm");
        }
      } else {
        reasons.push("no_measurable_stars");
      }

      // 4. Guiding excursion / wind gust / trailing (eccentricity)
      if (f.eccentricityMedian !== null && f.eccentricityMedian !== undefined) {
        const dynEccCap = eccBase !== null ? Math.max(0.48, eccBase + Math.max(3.5 * eccMad, 0.14)) : maxEccentricity;
        if (f.eccentricityMedian > maxEccentricity || (okList.length >= 3 && f.eccentricityMedian > dynEccCap)) {
          reasons.push("trailing");
        }
      }

      f.reasons = reasons;
      f.accepted = reasons.length === 0;
      for (const r of reasons) reasonCounts[r] = (reasonCounts[r] ?? 0) + 1;
      if (f.accepted) acceptedExp += f.exposureSec ?? 0;

      // SubframeSelector-style composite integration weight (0.05..1.00)
      const sharpScore = f.fwhmMedianPx && fwhmBase
        ? Math.min(1.0, (fwhmBase / Math.max(0.5, f.fwhmMedianPx)) ** 2)
        : 0.2;
      const roundScore = f.eccentricityMedian !== null && f.eccentricityMedian !== undefined
        ? Math.max(0, Math.min(1, 1.0 - f.eccentricityMedian / 0.85))
        : 0.3;
      const bgScore = bgBase !== null && f.backgroundMedian !== undefined && f.backgroundMedian > 1e-6
        ? Math.min(1.0, Math.max(0.05, bgBase / f.backgroundMedian))
        : 0.5;
      const starScore = Math.min(1.0, sc / starMax);
      f.weight = roundN(Math.max(0.05, Math.min(1.0, 0.40 * sharpScore + 0.20 * roundScore + 0.20 * bgScore + 0.20 * starScore)), 3);
    }

    byFilter.push({
      filter: filterName,
      totalFrames: list.length,
      acceptedFrames: list.filter((f) => f.accepted).length,
      rejectedFrames: list.filter((f) => !f.accepted).length,
      totalExposureSec: roundN(totalExp, 1),
      acceptedExposureSec: roundN(acceptedExp, 1),
      fwhmMedianPx: fwhmBase !== null ? roundN(fwhmBase, 3) : null,
      fwhmMadPx: fwhmBase !== null ? roundN(fwhmMad, 3) : null,
      eccentricityMedian: eccBase !== null ? roundN(eccBase, 3) : null,
      backgroundMedian: bgBase !== null ? roundN(bgBase, 6) : null,
      backgroundMad: bgBase !== null ? roundN(bgMad, 6) : null,
      starCountMedian: starBase !== null ? Math.round(starBase) : null,
      reasonCounts,
    });
  }

  const rejectedFrames = frames.filter((f) => !f.accepted);
  let quarantine: SubframeInspectReport["quarantine"] = undefined;
  if (options.moveRejectedTo) {
    const targetDir = resolve(options.moveRejectedTo);
    const apply = Boolean(options.applyQuarantine);
    const moved: Array<{ from: string; to: string; reasons: string[] }> = [];
    const errors: Array<{ filePath: string; message: string }> = [];
    if (apply) {
      for (const rf of rejectedFrames) {
        try {
          const dest = await moveFileSafe(rf.filePath, targetDir);
          moved.push({ from: rf.filePath, to: dest, reasons: rf.reasons });
        } catch (err) {
          errors.push({ filePath: rf.filePath, message: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    quarantine = {
      applied: apply,
      targetDirectory: targetDir,
      movedCount: moved.length,
      wouldMoveCount: rejectedFrames.length,
      moved,
      errors,
    };
  }

  return {
    directory: rootDir,
    scannedFiles: files.length,
    analyzedFrames: frames.length,
    skippedCalibrationFiles,
    acceptedFrames: frames.length - rejectedFrames.length,
    rejectedFrames: rejectedFrames.length,
    elapsedMs: Date.now() - t0,
    thresholds: {
      maxFwhmPx,
      maxEccentricity,
      minStars,
      minStarRatio,
      fwhmSigmaThreshold,
      bgSigmaThreshold,
    },
    byFilter,
    rejected: rejectedFrames.map((f) => ({
      fileName: f.fileName,
      relativePath: f.relativePath,
      filter: f.filter,
      reasons: f.reasons,
      fwhmMedianPx: f.fwhmMedianPx ?? null,
      eccentricityMedian: f.eccentricityMedian ?? null,
      starCount: f.starCount ?? null,
      backgroundMedian: f.backgroundMedian ?? null,
      weight: f.weight ?? null,
    })),
    ...(quarantine ? { quarantine } : {}),
    frames,
  };
}
