import { defineOperation } from "../operation.js";
import { contains, isFiniteNumber, isIntegerNumber, truncNumber } from "../es5.js";
import { OperationError, type JsonObject } from "../types.js";
import { hasOwnKey, isRecord, rejectUnknownKeys, requireString } from "../validators.js";
import { validateProcessId } from "../process-host.js";

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new OperationError("INVALID_ARGUMENTS", `${label} must be a string`);
  return value;
}

function optionalBool(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new OperationError("INVALID_ARGUMENTS", `${label} must be a boolean`);
  return value;
}

function optionalInt(value: unknown, label: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (!isIntegerNumber(value) || value < min || value > max)
    throw new OperationError("INVALID_ARGUMENTS", `${label} must be an integer in [${min}, ${max}]`);
  return value;
}

function optionalNum(value: unknown, label: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (!isFiniteNumber(value) || value < min || value > max)
    throw new OperationError("INVALID_ARGUMENTS", `${label} must be a number in [${min}, ${max}]`);
  return value;
}

function optionalRect(value: unknown, label: string): [number, number, number, number] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== 4 || value.some((n) => !isFiniteNumber(n)))
    throw new OperationError("INVALID_ARGUMENTS", `${label} must be [x0, y0, x1, y1]`);
  return [truncNumber(value[0] as number), truncNumber(value[1] as number), truncNumber(value[2] as number), truncNumber(value[3] as number)];
}

function nativeUnavailable(name: string): never {
  throw new OperationError("NATIVE_HOST_REQUIRED", `${name} requires the native C++ PCL Bifrost host`);
}

export const NATIVE_OPERATION_NAMES: readonly string[] = [
  "native.process.catalog",
  "native.process.metadata",
  "native.image.psf",
  "native.image.histogram",
  "native.image.wcs",
  "native.image.render",
  "native.image.gradient",
  "native.image.neutrality",
];

export const nativeProcessCatalog = defineOperation<{ category?: string | undefined; query?: string | undefined; includeDescriptions: boolean }>({
  name: "native.process.catalog",
  description: "List all installed PixInsight processes, categories, versions, and descriptions via native PCL.",
  argumentSchema: {
    type: "object", additionalProperties: false,
    properties: {
      category: { type: "string" },
      query: { type: "string" },
      includeDescriptions: { type: "boolean" },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["category", "query", "includeDescriptions"], "arguments");
    return {
      category: optionalString(input["category"], "arguments.category"),
      query: optionalString(input["query"], "arguments.query"),
      includeDescriptions: optionalBool(input["includeDescriptions"], "arguments.includeDescriptions", false),
    };
  },
  executor() { nativeUnavailable("native.process.catalog"); },
});

export const nativeProcessMetadata = defineOperation<{ processId: string; includeDescriptions: boolean }>({
  name: "native.process.metadata",
  description: "Inspect parameter types, factory defaults, numeric bounds, enum elements, table columns, and official descriptions via native PCL ProcessParameter.",
  argumentSchema: {
    type: "object", required: ["processId"], additionalProperties: false,
    properties: {
      processId: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]*$" },
      includeDescriptions: { type: "boolean" },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["processId", "includeDescriptions"], "arguments");
    const processId = requireString(input["processId"], "arguments.processId");
    validateProcessId(processId);
    return {
      processId,
      includeDescriptions: optionalBool(input["includeDescriptions"], "arguments.includeDescriptions", true),
    };
  },
  executor() { nativeUnavailable("native.process.metadata"); },
});

export const nativeImagePsf = defineOperation<{
  viewId: string; psfType: string; maxStars: number; sensitivity: number; radialProfiles: number;
}>({
  name: "native.image.psf",
  description: "Perform parallel 2D Moffat/Gaussian PSF fitting, five-zone field analysis, RGB bright-star radial profiling, and 32-bit star post-processing artifact auditing (clipping, dark ringing, chromatic fringing, chroma blotches, non-Planckian colors, hard edges) via native C++ PCL.",
  argumentSchema: {
    type: "object", required: ["viewId"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      psfType: { type: "string", enum: ["moffat", "moffat4", "moffat25", "gaussian"] },
      maxStars: { type: "integer", minimum: 10, maximum: 5000 },
      sensitivity: { type: "number", minimum: 0.01, maximum: 5.0 },
      radialProfiles: { type: "integer", minimum: 0, maximum: 20 },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "psfType", "maxStars", "sensitivity", "radialProfiles"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    const psfType = optionalString(input["psfType"], "arguments.psfType") ?? "moffat4";
    if (!contains(["moffat", "moffat4", "moffat25", "gaussian"], psfType))
      throw new OperationError("INVALID_ARGUMENTS", "arguments.psfType must be moffat, moffat4, moffat25 or gaussian");
    return {
      viewId,
      psfType,
      maxStars: optionalInt(input["maxStars"], "arguments.maxStars", 10, 5000, 400),
      sensitivity: optionalNum(input["sensitivity"], "arguments.sensitivity", 0.01, 5.0, 0.5),
      radialProfiles: optionalInt(input["radialProfiles"], "arguments.radialProfiles", 0, 20, 5),
    };
  },
  executor() { nativeUnavailable("native.image.psf"); },
});

export const nativeImageHistogram = defineOperation<{
  viewId: string; rect?: [number, number, number, number] | undefined; includeLuminance: boolean;
}>({
  name: "native.image.histogram",
  description: "Compute fast full-pixel statistics via native C++ PCL: per-channel and luminance exact quantiles (p001-p999), mean/stdDev, and zero/saturation clipping fractions.",
  argumentSchema: {
    type: "object", required: ["viewId"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      rect: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 },
      includeLuminance: { type: "boolean" },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "rect", "includeLuminance"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    return {
      viewId,
      rect: optionalRect(input["rect"], "arguments.rect"),
      includeLuminance: optionalBool(input["includeLuminance"], "arguments.includeLuminance", true),
    };
  },
  executor() { nativeUnavailable("native.image.histogram"); },
});

export const nativeImageWcs = defineOperation<{
  viewId: string;
  pixelPoints: Array<{ x: number; y: number }>;
  celestialPoints: Array<{ ra: number; dec: number }>;
}>({
  name: "native.image.wcs",
  description: "Read WCS astrometric geometry and perform high-precision bidirectional pixel <-> RA/Dec transforms via native C++ PCL AstrometricMetadata.",
  argumentSchema: {
    type: "object", required: ["viewId"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      pixelPoints: { type: "array" },
      celestialPoints: { type: "array" },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "pixelPoints", "celestialPoints"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    const pixelPoints: Array<{ x: number; y: number }> = [];
    if (hasOwnKey(input, "pixelPoints") && input["pixelPoints"] !== undefined) {
      const rawPixelPoints = input["pixelPoints"];
      if (!Array.isArray(rawPixelPoints) || rawPixelPoints.length > 100)
        throw new OperationError("INVALID_ARGUMENTS", "arguments.pixelPoints must be an array of at most 100 points");
      for (let index = 0; index < rawPixelPoints.length; index += 1) {
        const item = rawPixelPoints[index];
        if (!isRecord(item) || !isFiniteNumber(item["x"]) || !isFiniteNumber(item["y"]))
          throw new OperationError("INVALID_ARGUMENTS", "each pixelPoint requires finite numeric x and y");
        pixelPoints.push({ x: item["x"], y: item["y"] });
      }
    }
    const celestialPoints: Array<{ ra: number; dec: number }> = [];
    if (hasOwnKey(input, "celestialPoints") && input["celestialPoints"] !== undefined) {
      const rawCelestialPoints = input["celestialPoints"];
      if (!Array.isArray(rawCelestialPoints) || rawCelestialPoints.length > 100)
        throw new OperationError("INVALID_ARGUMENTS", "arguments.celestialPoints must be an array of at most 100 points");
      for (let index = 0; index < rawCelestialPoints.length; index += 1) {
        const item = rawCelestialPoints[index];
        if (!isRecord(item) || !isFiniteNumber(item["ra"]) || !isFiniteNumber(item["dec"]))
          throw new OperationError("INVALID_ARGUMENTS", "each celestialPoint requires finite numeric ra and dec (degrees)");
        celestialPoints.push({ ra: item["ra"], dec: item["dec"] });
      }
    }
    return { viewId, pixelPoints, celestialPoints } as JsonObject & {
      viewId: string; pixelPoints: Array<{ x: number; y: number }>; celestialPoints: Array<{ ra: number; dec: number }>;
    };
  },
  executor() { nativeUnavailable("native.image.wcs"); },
});

export const nativeImageRender = defineOperation<{
  viewId: string; outputPath: string; stf: string;
  rect?: [number, number, number, number] | undefined;
  downsample?: number | undefined; maxEdge?: number | undefined; quality: number;
}>({
  name: "native.image.render",
  description: "Render an open view to JPEG directly in C++20 PCL without creating temporary ImageWindows (single-pass box downsample + AutoSTF/view/explicit MTF).",
  argumentSchema: {
    type: "object", required: ["viewId", "outputPath"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      outputPath: { type: "string", minLength: 1 },
      stf: { type: "string", enum: ["auto", "auto_unlinked", "asis", "view"] },
      displayFunction: { type: "array" },
      rect: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 },
      downsample: { type: "integer", minimum: 1, maximum: 16 },
      maxEdge: { type: "integer", minimum: 128, maximum: 8192 },
      quality: { type: "integer", minimum: 10, maximum: 100 },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "outputPath", "stf", "displayFunction", "rect", "downsample", "maxEdge", "quality"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    const outputPath = requireString(input["outputPath"], "arguments.outputPath");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    if (!outputPath) throw new OperationError("INVALID_ARGUMENTS", "arguments.outputPath must be non-empty");
    const stf = optionalString(input["stf"], "arguments.stf") ?? "auto";
    return {
      viewId,
      outputPath,
      stf,
      rect: optionalRect(input["rect"], "arguments.rect"),
      downsample: input["downsample"] !== undefined ? optionalInt(input["downsample"], "arguments.downsample", 1, 16, 1) : undefined,
      maxEdge: input["maxEdge"] !== undefined ? optionalInt(input["maxEdge"], "arguments.maxEdge", 128, 8192, 1200) : undefined,
      quality: optionalInt(input["quality"], "arguments.quality", 10, 100, 95),
    };
  },
  executor() { nativeUnavailable("native.image.render"); },
});

export const nativeImageGradient = defineOperation<{
  viewId: string; gridSize: number; boxFraction: number;
}>({
  name: "native.image.gradient",
  description: "Compute a grid-of-boxes background median map and per-channel least-squares plane fit directly in native C++20 PCL.",
  argumentSchema: {
    type: "object", required: ["viewId"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      gridSize: { type: "integer", minimum: 2, maximum: 9 },
      boxFraction: { type: "number", minimum: 0.01, maximum: 0.2 },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "gridSize", "boxFraction"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    return {
      viewId,
      gridSize: optionalInt(input["gridSize"], "arguments.gridSize", 2, 9, 5),
      boxFraction: optionalNum(input["boxFraction"], "arguments.boxFraction", 0.01, 0.2, 0.04),
    };
  },
  executor() { nativeUnavailable("native.image.gradient"); },
});

export const nativeImageNeutrality = defineOperation<{
  viewId: string; mode: string; signalChannel: string; targetSamples: number;
}>({
  name: "native.image.neutrality",
  description: "Measure linear sky-band color neutrality or post-stretch background chroma and signal medians directly in native C++20 PCL.",
  argumentSchema: {
    type: "object", required: ["viewId", "mode"], additionalProperties: false,
    properties: {
      viewId: { type: "string", minLength: 1 },
      mode: { type: "string", enum: ["linear", "poststretch"] },
      signalChannel: { type: "string", enum: ["R", "G", "B"] },
      targetSamples: { type: "integer", minimum: 1000, maximum: 1000000 },
    },
  },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "mode", "signalChannel", "targetSamples"], "arguments");
    const viewId = requireString(input["viewId"], "arguments.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "arguments.viewId must be non-empty");
    const mode = requireString(input["mode"], "arguments.mode");
    if (mode !== "linear" && mode !== "poststretch")
      throw new OperationError("INVALID_ARGUMENTS", "arguments.mode must be 'linear' or 'poststretch'");
    const signalChannel = optionalString(input["signalChannel"], "arguments.signalChannel") ?? "R";
    if (!contains(["R", "G", "B"], signalChannel))
      throw new OperationError("INVALID_ARGUMENTS", "arguments.signalChannel must be R, G or B");
    return {
      viewId,
      mode,
      signalChannel,
      targetSamples: optionalInt(input["targetSamples"], "arguments.targetSamples", 1000, 1000000, 150000),
    };
  },
  executor() { nativeUnavailable("native.image.neutrality"); },
});
