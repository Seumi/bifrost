import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import type { BifrostPort } from "../bifrost/port.js";
import { execPjsrJson } from "../pjsr/exec.js";
import { imageDimensionsSchema, renderResultSchema, starMetricsResultSchema } from "../pjsr/results.js";
import { renderScript, dimsScript, guardViewScript } from "../pjsr/render.js";
import { noiseScript } from "../pjsr/measure-noise.js";
import { gradientScript } from "../pjsr/measure-gradient.js";
import { neutralityScript } from "../pjsr/measure-neutrality.js";
import { starMetricsScript } from "../pjsr/measure-stars.js";

type Rect = [number, number, number, number];
export type CriticPhase = "linear" | "poststretch" | "final";

/** Create a review artifact independently of the MCP transport/presentation. */
export async function generateCriticPack(
  bifrost: BifrostPort,
  viewId: string,
  outputDir: string,
  phase: CriticPhase,
  faintRect?: Rect,
  starsRect?: Rect,
  signalChannel: "R" | "G" | "B" = "R"
) {
  bifrost = bifrost.bind ? await bifrost.bind() : bifrost;
  await mkdir(outputDir, { recursive: true });
  const stf = phase === "linear" ? "auto" : "asis";
  const dims = await execPjsrJson(bifrost, dimsScript(viewId), undefined, imageDimensionsSchema);
  const W = dims.width, H = dims.height;
  const guarded: BifrostPort = { identity: bifrost.identity, request(operation, args, options) {
    if (operation !== "script.evaluate" || typeof args?.code !== "string") throw new Error("Invalid composite operation");
    return bifrost.request(operation, { ...args, code: guardViewScript(args.code, dims.source) }, options);
  } };

  const renders: Record<string, z.infer<typeof renderResultSchema>> = {};
  const render = async (name: string, rect?: Rect, downsample?: number) => {
    renders[name] = await execPjsrJson(
      guarded,
      renderScript(viewId, join(outputDir, name), stf, rect, downsample),
      undefined, renderResultSchema
    );
  };

  // Full field, ~1500px long edge.
  await render("full.jpg", undefined, Math.max(1, Math.ceil(Math.max(W, H) / 1500)));

  // 1:1 crops: corners + core (clamped box helper).
  const box = (cx: number, cy: number, bw: number, bh: number): Rect => {
    const x0 = Math.max(0, Math.min(W - bw, Math.round(cx - bw / 2)));
    const y0 = Math.max(0, Math.min(H - bh, Math.round(cy - bh / 2)));
    return [x0, y0, x0 + Math.min(bw, W), y0 + Math.min(bh, H)];
  };
  const cw = Math.min(900, W), ch = Math.min(640, H);
  await render("corner-tl.jpg", box(cw / 2, ch / 2, cw, ch));
  await render("corner-tr.jpg", box(W - cw / 2, ch / 2, cw, ch));
  await render("corner-bl.jpg", box(cw / 2, H - ch / 2, cw, ch));
  await render("corner-br.jpg", box(W - cw / 2, H - ch / 2, cw, ch));
  await render("core.jpg", box(W / 2, H / 2, cw, ch));
  if (faintRect) await render("faint.jpg", faintRect);

  // Metrics + brightest-star crop.
  const metrics: Record<string, unknown> = { viewId, phase, width: W, height: H, source: dims.source, runtime: bifrost.identity ?? null };
  metrics.noise = await execPjsrJson(guarded, noiseScript(viewId));
  metrics.gradient = await execPjsrJson(guarded, gradientScript(viewId, 5, 0.04));
  if (dims.isColor) {
    try {
      metrics.neutrality = await execPjsrJson(
        guarded,
        neutralityScript(viewId, phase === "linear" ? "linear" : "poststretch", signalChannel, 150000)
      );
    } catch (err) {
      metrics.neutrality = { error: err instanceof Error ? err.message : String(err) };
    }
  }
  const stars = await execPjsrJson(
    guarded, starMetricsScript(viewId, 200), 600000, starMetricsResultSchema
  );
  metrics.stars = stars;
  // Pairwise packs must share starsRect; auto-picking can land on different
  // stars and make a blind comparison invalid.
  if (starsRect) {
    await render("stars.jpg", starsRect);
  } else {
    const bright = stars.brightestStars[0];
    if (bright) await render("stars.jpg", box(bright.x, bright.y, Math.min(600, W), Math.min(400, H)));
  }

  metrics.renders = renders;
  const warnings = Object.values(renders).flatMap((r) => r.warnings);
  if (warnings.length) metrics.warnings = warnings;
  await writeFile(join(outputDir, "metrics.json"), JSON.stringify(metrics, null, 2), "utf-8");

  return {
    packDir: outputDir,
    files: [...Object.keys(renders), "metrics.json"],
    phase,
    stf,
    warnings,
  };
}
