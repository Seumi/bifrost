import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const CAPTURE_DIR = join(tmpdir(), "bifrost-roi-captures");
const MAX_CAPTURES = 16;
const MAX_CLIENT_DATA_BYTES = 10 * 1024 * 1024;
const SAFE_CAPTURE_ID_RE = /^[a-zA-Z0-9._-]+$/;

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export interface RoiCaptureRecord {
  captureId: string;
  captureUri: string;
  captureFilename: string;
  captureFilePath: string;
  mimeType: string;
  bytes: number;
  width?: number;
  height?: number;
  rect?: [number, number, number, number];
  createdAt: string;
}

interface StoredRoiCapture extends RoiCaptureRecord {
  data: Buffer;
  label: string;
}

export interface SaveRoiCaptureInput {
  bytes: Buffer;
  mimeType?: string;
  label?: string;
  width?: number;
  height?: number;
  rect?: [number, number, number, number];
}

export type SaveRoiCaptureFn = (input: SaveRoiCaptureInput) => Promise<RoiCaptureRecord>;

function sanitizeSlug(raw: string | undefined): string {
  const cleaned = (raw ?? "roi")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || "roi";
}

export function decodeImageDataUrl(dataUrl: string): { bytes: Buffer; mimeType: string } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    throw new Error("Invalid clientDataUrl: expected base64 data URL for image/jpeg, image/png, or image/webp.");
  }
  const mimeType = match[1]!;
  const b64 = match[2]!.replace(/\s+/g, "");
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length === 0) {
    throw new Error("Invalid clientDataUrl: decoded image payload is empty.");
  }
  if (bytes.length > MAX_CLIENT_DATA_BYTES) {
    throw new Error(`clientDataUrl exceeds ${MAX_CLIENT_DATA_BYTES} byte limit (${bytes.length} bytes).`);
  }
  return { bytes, mimeType };
}

/**
 * Registers the `bifrost://roi/{captureId}` dynamic MCP resource template on the given server
 * and returns a `saveRoiCapture()` helper backed by a bounded LRU cache + temp file mirror.
 *
 * When the user clicks "Add to Context" on an ROI in Bifrost Studio, the cropped JPEG is stored
 * here and attached via SEP-1865 `updateModelContext` (`resource_link` / `image` + local file path)
 * so the model can inspect the exact cropped pixels with `read_resource` or `read_file`.
 */
export function registerRoiCaptureResource(server: McpServer): SaveRoiCaptureFn {
  const store = new Map<string, StoredRoiCapture>();

  const saveRoiCapture: SaveRoiCaptureFn = async (input) => {
    const mimeType = input.mimeType && EXT_BY_MIME[input.mimeType] ? input.mimeType : "image/jpeg";
    const ext = EXT_BY_MIME[mimeType] ?? ".jpg";
    const slug = sanitizeSlug(input.label);
    const dimsPart = input.rect
      ? `_${Math.max(1, Math.round(input.rect[2] - input.rect[0]))}x${Math.max(1, Math.round(input.rect[3] - input.rect[1]))}`
      : (typeof input.width === "number" && typeof input.height === "number" ? `_${input.width}x${input.height}` : "");
    const token = randomUUID().slice(0, 8);
    const captureId = `${slug}${dimsPart}_${token}${ext}`;
    const captureFilename = `${slug}${dimsPart}${ext}`;
    const captureUri = `bifrost://roi/${captureId}`;
    const captureFilePath = join(CAPTURE_DIR, captureId);

    await mkdir(CAPTURE_DIR, { recursive: true });
    await writeFile(captureFilePath, input.bytes);

    const record: StoredRoiCapture = {
      captureId,
      captureUri,
      captureFilename,
      captureFilePath,
      mimeType,
      bytes: input.bytes.length,
      ...(typeof input.width === "number" ? { width: input.width } : {}),
      ...(typeof input.height === "number" ? { height: input.height } : {}),
      ...(input.rect ? { rect: [...input.rect] as [number, number, number, number] } : {}),
      createdAt: new Date().toISOString(),
      data: Buffer.from(input.bytes),
      label: input.label?.trim() || "ROI",
    };

    store.set(captureId, record);
    while (store.size > MAX_CAPTURES) {
      const oldestKey = store.keys().next().value;
      if (!oldestKey) break;
      const oldest = store.get(oldestKey);
      store.delete(oldestKey);
      if (oldest) {
        void unlink(oldest.captureFilePath).catch(() => {});
      }
    }

    return {
      captureId: record.captureId,
      captureUri: record.captureUri,
      captureFilename: record.captureFilename,
      captureFilePath: record.captureFilePath,
      mimeType: record.mimeType,
      bytes: record.bytes,
      ...(record.width !== undefined ? { width: record.width } : {}),
      ...(record.height !== undefined ? { height: record.height } : {}),
      ...(record.rect ? { rect: record.rect } : {}),
      createdAt: record.createdAt,
    };
  };

  if (typeof server.registerResource === "function") {
    const template = new ResourceTemplate("bifrost://roi/{captureId}", {
      list: async () => ({
        resources: [...store.values()].map((item) => ({
          uri: item.captureUri,
          name: item.captureFilename,
          title: `ROI · ${item.label}${item.width && item.height ? ` (${item.width}x${item.height})` : ""}`,
          description: item.rect
            ? `Cropped ROI screenshot of ${item.label} at rect=[${item.rect.join(", ")}]`
            : `Screenshot capture of ${item.label}`,
          mimeType: item.mimeType,
        })),
      }),
    });

    server.registerResource(
      "Bifrost ROI Captures",
      template,
      {
        title: "Bifrost Studio ROI Screenshots",
        description: "Cropped JPEG/PNG screenshots captured from Bifrost Studio ROI selections and attached to model context.",
        mimeType: "image/jpeg",
      },
      async (uri, variables) => {
        const rawId = typeof variables.captureId === "string"
          ? variables.captureId
          : Array.isArray(variables.captureId)
            ? variables.captureId[0] ?? ""
            : "";
        const captureId = decodeURIComponent(rawId);
        const entry = store.get(captureId);
        if (entry) {
          return {
            contents: [{
              uri: uri.href,
              mimeType: entry.mimeType,
              blob: entry.data.toString("base64"),
            }],
          };
        }
        // Fallback to temp disk mirror if the server restarted after capture
        if (captureId && SAFE_CAPTURE_ID_RE.test(captureId)) {
          const diskPath = join(CAPTURE_DIR, captureId);
          try {
            const data = await readFile(diskPath);
            const extMatch = /\.[a-z0-9]+$/i.exec(captureId);
            const mimeType = (extMatch ? MIME_BY_EXT[extMatch[0].toLowerCase()] : undefined) ?? "image/jpeg";
            return {
              contents: [{
                uri: uri.href,
                mimeType,
                blob: data.toString("base64"),
              }],
            };
          } catch {}
        }
        throw new Error(`Bifrost ROI capture '${captureId || uri.href}' not found or expired.`);
      },
    );
  }

  return saveRoiCapture;
}
