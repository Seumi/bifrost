// Pure matching and presentation for verified PixInsight facts. Facts are
// advisory: even a critical match never narrows Bifrost's generic capability.

import { FACTS, type Fact, type ProcessCall } from "./facts.js";

export interface FactHit {
  fact: Fact;
  /** Settings keys that triggered it, when the trigger was a dead parameter. */
  params?: string[];
}

const appliesTo = (fact: Fact, processId: string): boolean =>
  fact.processes.some((name) => name.toLowerCase() === processId.toLowerCase());

/** Facts of a given severity registered for a process, regardless of the call. */
export function factsForProcess(processId: string, severity?: Fact["severity"]): Fact[] {
  return FACTS.filter((fact) => appliesTo(fact, processId) && (!severity || fact.severity === severity));
}

/** Dead/nonexistent parameter name -> the fact that says so, for one process. */
export function deadParamsFor(processId: string): Map<string, Fact> {
  const dead = new Map<string, Fact>();
  for (const fact of factsForProcess(processId)) {
    for (const param of fact.deadParams ?? []) dead.set(param.toLowerCase(), fact);
  }
  return dead;
}

/** Evaluate one run_process call against every fact registered for that process. */
export function checkProcessCall(call: ProcessCall): { critical: FactHit[]; warnings: FactHit[] } {
  const critical: FactHit[] = [];
  const warnings: FactHit[] = [];

  for (const fact of factsForProcess(call.processId)) {
    if (fact.severity === "note") continue;
    const hitParams = (fact.deadParams ?? []).filter((param) =>
      Object.keys(call.settings).some((key) => key.toLowerCase() === param.toLowerCase()),
    );
    let fired = hitParams.length > 0;
    if (!fired && fact.when) {
      try {
        fired = fact.when(call);
      } catch {
        // A broken advisory predicate must not break the generic process call.
        fired = false;
      }
    }
    if (!fired) continue;
    const hit: FactHit = hitParams.length > 0 ? { fact, params: hitParams } : { fact };
    (fact.severity === "critical" ? critical : warnings).push(hit);
  }
  return { critical, warnings };
}

const render = (hit: FactHit): string => {
  const { fact } = hit;
  const head = hit.params?.length ? `${fact.summary} (${hit.params.join(", ")})` : fact.summary;
  const fix = fact.fix ? `\n  Suggested alternative: ${fact.fix}` : "";
  return `- [${fact.id}] ${head}${fix}\n  Verified against PixInsight ${fact.verified.piVersion}, ${fact.verified.date}.`;
};

/** Advisory facts appended after execution. */
export function formatWarnings(notices: FactHit[]): string {
  return `\n\nVerified facts (advisory):\n${notices.map(render).join("\n")}`;
}

/** Known facts appended to get_process_parameters. */
export function formatNotes(processId: string): string {
  const notes = factsForProcess(processId);
  if (notes.length === 0) return "";
  return `\n\nKnown facts for ${processId}:\n${notes.map((fact) => render({ fact })).join("\n")}`;
}

