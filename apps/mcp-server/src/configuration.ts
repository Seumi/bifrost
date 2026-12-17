export const OPTIONAL_TOOLS = ["render_critic_pack", "export_container", "list_instances", "discover_assets"] as const;
export type OptionalTool = typeof OPTIONAL_TOOLS[number];
export interface ServerOptions { optionalTools?: readonly OptionalTool[]; }

export function optionalTools(options: ServerOptions): Set<OptionalTool> {
  const selected = new Set(options.optionalTools ?? []);
  for (const name of selected) {
    if (!(OPTIONAL_TOOLS as readonly string[]).includes(name)) throw new Error(`Unknown optional MCP tool: ${name}`);
  }
  return selected;
}

/** Startup configuration controls only the exposed entry points; runtime capabilities remain intact. */
export function resolveServerOptions(env: NodeJS.ProcessEnv = process.env): ServerOptions {
  const value = (env.BIFROST_MCP_OPTIONAL_TOOLS ?? env.SOTHIS_MCP_OPTIONAL_TOOLS)?.trim() ?? "";
  const names = value === "all" ? [...OPTIONAL_TOOLS] : value.split(",").map((name) => name.trim()).filter(Boolean);
  const options = { optionalTools: names as OptionalTool[] };
  optionalTools(options);
  return options;
}
