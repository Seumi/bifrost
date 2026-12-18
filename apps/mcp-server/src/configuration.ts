export const OPTIONAL_TOOLS = ["render_critic_pack", "export_container", "list_instances", "discover_assets"] as const;
export type OptionalTool = typeof OPTIONAL_TOOLS[number];
export interface ServerOptions {
  optionalTools?: readonly OptionalTool[];
  /** Enable the experimental Bifrost Studio MCP App UI (`open_studio`, `manage_plan`, `ui://bifrost/studio.html`). Hidden by default; opt in via `BIFROST_ENABLE_STUDIO=1`. */
  studio?: boolean;
}

export function optionalTools(options: ServerOptions): Set<OptionalTool> {
  const selected = new Set(options.optionalTools ?? []);
  for (const name of selected) {
    if (!(OPTIONAL_TOOLS as readonly string[]).includes(name)) throw new Error(`Unknown optional MCP tool: ${name}`);
  }
  return selected;
}

function parseBooleanFlag(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? "");
}

/** Startup configuration controls only the exposed entry points; runtime capabilities remain intact. */
export function resolveServerOptions(env: NodeJS.ProcessEnv = process.env): ServerOptions {
  const value = (env.BIFROST_MCP_OPTIONAL_TOOLS ?? env.SOTHIS_MCP_OPTIONAL_TOOLS)?.trim() ?? "";
  const names = value === "all" ? [...OPTIONAL_TOOLS] : value.split(",").map((name) => name.trim()).filter(Boolean);
  const options: ServerOptions = {
    optionalTools: names as OptionalTool[],
    studio: parseBooleanFlag(env.BIFROST_ENABLE_STUDIO),
  };
  optionalTools(options);
  return options;
}
