import { imageStatisticsScript } from "./image-statistics.js";
import { noiseScript } from "./measure-noise.js";
import { gradientScript } from "./measure-gradient.js";
import { neutralityScript } from "./measure-neutrality.js";
import { starMetricsScript } from "./measure-stars.js";
import { structureColorScript } from "./measure-structure-color.js";
import { regionsScript, type MeasurementRegion } from "./measure-regions.js";
import { noiseSpectrumScript, colorSpectrumScript } from "./measure-spectrum.js";
import { diffAuditScript, channelRegressionScript, artifactScanScript } from "./measure-scientific.js";

export type MeasurementSpec =
  | { kind: "statistics" }
  | { kind: "noise" }
  | { kind: "noise_spectrum"; rect?: [number, number, number, number]; baselineViewId?: string }
  | { kind: "color_spectrum"; rect?: [number, number, number, number]; referencePath?: string; includeBackground?: boolean; targetSamples?: number }
  | { kind: "diff_audit"; baselineViewId: string; truthViewId?: string; rect?: [number, number, number, number] }
  | { kind: "channel_regression"; referenceViewId: string; mode?: "pcs_continuum" | "hdr_scale"; rect?: [number, number, number, number]; targetSamples?: number }
  | { kind: "artifact_scan"; maxTrails?: number; trailSnrThreshold?: number; maxHaloStars?: number; maxHaloRadiusPx?: number }
  | { kind: "gradient"; gridSize: number; boxFraction: number }
  | { kind: "neutrality"; mode: "linear" | "poststretch"; signalChannel: "R" | "G" | "B"; targetSamples: number }
  | { kind: "stars"; maxStars: number }
  | { kind: "structure_color"; rect?: [number, number, number, number]; tileGrid: number; targetSamples: number }
  | { kind: "regions"; regions: MeasurementRegion[]; targetSamples: number; maskViewId?: string };

/** Build only the selected metric scripts, execute them in a single host call, and preserve each result/error along with source state. */
export function measureImageScript(viewIds: string[], metrics: MeasurementSpec[]): string {
  const jobs: { metricIndex: number; kind: MeasurementSpec["kind"]; viewIds: string[]; code: string }[] = [];
  metrics.forEach((metric, metricIndex) => {
    if (metric.kind === "regions") {
      jobs.push({ metricIndex, kind: metric.kind, viewIds, code: regionsScript(viewIds, metric.regions, metric.targetSamples, metric.maskViewId) });
      return;
    }
    for (const viewId of viewIds) {
      let code: string;
      switch (metric.kind) {
        case "statistics": code = imageStatisticsScript(viewId); break;
        case "noise": code = noiseScript(viewId); break;
        case "noise_spectrum": code = noiseSpectrumScript(viewId, metric.rect ?? null, metric.baselineViewId ?? null); break;
        case "color_spectrum":
          code = colorSpectrumScript(viewId, {
            rect: metric.rect ?? null,
            referencePath: metric.referencePath ?? null,
            includeBackground: metric.includeBackground ?? false,
            targetSamples: metric.targetSamples ?? 120000,
          });
          break;
        case "diff_audit":
          code = diffAuditScript(viewId, metric.baselineViewId, {
            truthViewId: metric.truthViewId ?? null,
            rect: metric.rect ?? null,
          });
          break;
        case "channel_regression":
          code = channelRegressionScript(viewId, metric.referenceViewId, {
            ...(metric.mode !== undefined ? { mode: metric.mode } : {}),
            rect: metric.rect ?? null,
            ...(metric.targetSamples !== undefined ? { targetSamples: metric.targetSamples } : {}),
          });
          break;
        case "artifact_scan":
          code = artifactScanScript(viewId, {
            ...(metric.maxTrails !== undefined ? { maxTrails: metric.maxTrails } : {}),
            ...(metric.trailSnrThreshold !== undefined ? { trailSnrThreshold: metric.trailSnrThreshold } : {}),
            ...(metric.maxHaloStars !== undefined ? { maxHaloStars: metric.maxHaloStars } : {}),
            ...(metric.maxHaloRadiusPx !== undefined ? { maxHaloRadiusPx: metric.maxHaloRadiusPx } : {}),
          });
          break;
        case "gradient": code = gradientScript(viewId, metric.gridSize, metric.boxFraction); break;
        case "neutrality": code = neutralityScript(viewId, metric.mode, metric.signalChannel, metric.targetSamples); break;
        case "stars": code = starMetricsScript(viewId, metric.maxStars); break;
        case "structure_color": code = structureColorScript(viewId, metric.rect ?? null, metric.tileGrid, metric.targetSamples); break;
      }
      jobs.push({ metricIndex, kind: metric.kind, viewIds: [viewId], code });
    }
  });
  const observedIds = [...new Set([...viewIds, ...metrics.flatMap((metric) => metric.kind === "regions" && metric.maskViewId ? [metric.maskViewId] : [])])];
  return `(function(){
var ids=${JSON.stringify(observedIds)},jobs=${JSON.stringify(jobs)};
function state(id){var v=View.viewById(id);if(!v||v.isNull)throw new Error("View not found: "+id);
return {viewId:v.fullId,viewUniqueId:v.uniqueId,historyPosition:v.historyIndex};}
var sources=ids.map(state),results=[],complete=true;
for(var i=0;i<jobs.length;++i){
  var job=jobs[i],result={metricIndex:job.metricIndex,kind:job.kind,viewIds:job.viewIds};
  try {
    var sourceUnchanged=ids.every(function(id,index){var current=state(id),before=sources[index];return current.viewUniqueId===before.viewUniqueId&&current.historyPosition===before.historyPosition;});
    if(!sourceUnchanged)throw new Error("SOURCE_CHANGED: measurement source changed");
    var value=(0,eval)(job.code);
    if(typeof value!=="string")throw new Error("Measurement did not return JSON text");
    var data=JSON.parse(value);
    if(data&&data.error)throw new Error(String(data.error));
    result.ok=true;result.data=data;
  } catch(error){complete=false;result.ok=false;result.error={message:String(error&&error.message?error.message:error)};}
  results.push(result);
}
var sourcesAfter=ids.map(state);
var sourceStateUnchanged=sourcesAfter.every(function(after,index){var before=sources[index];return after.viewUniqueId===before.viewUniqueId&&after.historyPosition===before.historyPosition;});
return JSON.stringify({complete:complete&&sourceStateUnchanged,sources:sources,sourcesAfter:sourcesAfter,sourceStateUnchanged:sourceStateUnchanged,
  pixelEqualityChecked:false,measurements:results});
})()`;
}
