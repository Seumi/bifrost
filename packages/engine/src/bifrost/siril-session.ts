import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { JsonObject, JsonValue } from "@bifrost/contracts/bifrost";
import { BifrostClient, BifrostTransportError } from "./client.js";
import { instanceDescriptorPath, instanceEndpoint } from "./config.js";
import {
  discoverBifrostInstances,
  probeBifrostEndpoint,
  readDescriptorEndpoint,
  type BifrostInstanceInfo,
} from "./discovery.js";
import type {
  BifrostCancelResult,
  BifrostPort,
  BifrostRequestOptions,
  BifrostRequestStatus,
  BifrostSubmission,
} from "./port.js";
import { resolveSirilConfig, type SirilRuntimeConfig } from "./siril-config.js";

function quoteSirilScriptPath(p: string): string {
  const escaped = p.replace(/\\/g, "/").replace(/'/g, "\\'");
  return `'${escaped}'`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface SirilSessionStatus {
  homeDir: string;
  sirilCliPath: string | null;
  sirilGuiPath: string | null;
  bridgeScriptPath: string;
  autoSpawnCli: boolean;
  managedCliRunning: boolean;
  managedCliPid: number | null;
  managedCliSlot: number | null;
  pinnedInstanceId: number | null;
  instances: BifrostInstanceInfo[];
}

/**
 * Dual-mode BifrostPort for Siril 1.4+:
 * 1. Automatically prefers a Live Siril GUI instance (mode="gui") whenever running.
 * 2. Seamlessly auto-spawns and manages a background headless `siril-cli` worker (mode="cli")
 *    when no Siril GUI bridge is running, giving zero-click operation out of the box.
 */
export class SirilSessionManager implements BifrostPort {
  private readonly cfg: SirilRuntimeConfig;
  private readonly client: BifrostClient;
  private pinnedInstanceId: number | null;
  private cliChild: ChildProcess | null = null;
  private cliSlot: number | null = null;
  private cliStderrTail = "";
  private spawning: Promise<number> | null = null;
  private cleanupRegistered = false;

  constructor(overrides: Partial<SirilRuntimeConfig> = {}) {
    this.cfg = { ...resolveSirilConfig(), ...overrides };
    this.pinnedInstanceId = this.cfg.instanceId ?? null;
    this.client = new BifrostClient({
      homeDir: this.cfg.homeDir,
      instanceId: this.pinnedInstanceId ?? this.cfg.cliSlot,
      connectTimeoutMs: this.cfg.connectTimeoutMs,
      defaultTimeoutMs: this.cfg.defaultTimeoutMs,
    });
  }

  getHomeDir(): string {
    return this.cfg.homeDir;
  }

  getConfig(): SirilRuntimeConfig {
    return this.cfg;
  }

  selectInstance(instanceId: number | null): void {
    this.pinnedInstanceId = instanceId;
    if (instanceId !== null) this.client.setInstance(instanceId);
  }

  async discoverInstances(): Promise<BifrostInstanceInfo[]> {
    return discoverBifrostInstances(this.cfg.homeDir, Math.min(this.cfg.connectTimeoutMs, 600));
  }

  async status(): Promise<SirilSessionStatus> {
    const instances = await this.discoverInstances();
    return {
      homeDir: this.cfg.homeDir,
      sirilCliPath: this.cfg.sirilCliPath,
      sirilGuiPath: this.cfg.sirilGuiPath,
      bridgeScriptPath: this.cfg.bridgeScriptPath,
      autoSpawnCli: this.cfg.autoSpawnCli,
      managedCliRunning: Boolean(this.cliChild && this.cliChild.exitCode === null),
      managedCliPid: this.cliChild?.pid ?? null,
      managedCliSlot: this.cliSlot,
      pinnedInstanceId: this.pinnedInstanceId,
      instances,
    };
  }

  private registerExitCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;
    const onExit = () => {
      try {
        if (this.cliChild && this.cliChild.exitCode === null) {
          this.cliChild.kill("SIGTERM");
        }
      } catch {}
    };
    process.once("exit", onExit);
  }

  async ensureHeadlessCli(slotOverride?: number): Promise<number> {
    if (this.spawning) return this.spawning;
    const promise = this.spawnHeadlessCliInternal(slotOverride);
    this.spawning = promise;
    try {
      return await promise;
    } finally {
      if (this.spawning === promise) this.spawning = null;
    }
  }

  private async spawnHeadlessCliInternal(slotOverride?: number): Promise<number> {
    if (!this.cfg.sirilCliPath || !existsSync(this.cfg.sirilCliPath)) {
      throw new BifrostTransportError(
        "SIRIL_CLI_NOT_FOUND",
        "No live Siril GUI bridge found and `siril-cli` binary could not be located. " +
          "Install Siril >= 1.4.0 or set BIFROST_SIRIL_CLI, or start Bifrost_Bridge.py inside Siril GUI.",
      );
    }
    if (!existsSync(this.cfg.bridgeScriptPath)) {
      throw new BifrostTransportError(
        "SIRIL_BRIDGE_NOT_FOUND",
        `Bifrost Siril bridge script not found at ${this.cfg.bridgeScriptPath}.`,
      );
    }

    // Reuse existing live managed CLI instance if healthy
    if (this.cliChild && this.cliChild.exitCode === null && this.cliSlot !== null) {
      const ep = instanceEndpoint(this.cfg.homeDir, this.cliSlot);
      const probed = await probeBifrostEndpoint(ep, 400);
      if (probed.live) return this.cliSlot;
      await this.stopHeadlessCli();
    }

    // Pick a free CLI slot (101+)
    const existing = await this.discoverInstances();
    const busySlots = new Set(existing.filter((i) => i.live).map((i) => i.instanceId));
    let slot = slotOverride ?? this.cfg.cliSlot;
    while (busySlots.has(slot)) slot += 1;

    const endpoint = instanceEndpoint(this.cfg.homeDir, slot);
    const descriptorPath = instanceDescriptorPath(this.cfg.homeDir, slot);
    this.cliStderrTail = "";

    const child = spawn(this.cfg.sirilCliPath, ["-s", "-"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        BIFROST_SIRIL_HOME: this.cfg.homeDir,
        BIFROST_SIRIL_SLOT: String(slot),
        ...(this.cfg.workingDirectory ? { BIFROST_SIRIL_WD: this.cfg.workingDirectory } : {}),
      },
    });
    this.cliChild = child;
    this.cliSlot = slot;
    this.registerExitCleanup();

    let exited = false;
    let exitCode: number | null = null;
    let readySeen = false;

    const appendTail = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (text.includes("BIFROST_SIRIL_READY")) readySeen = true;
      this.cliStderrTail = (this.cliStderrTail + text).slice(-2500);
    };
    child.stdout?.on("data", appendTail);
    child.stderr?.on("data", appendTail);
    child.once("exit", (code) => {
      exited = true;
      exitCode = code;
      if (this.cliChild === child) {
        this.cliChild = null;
        this.cliSlot = null;
      }
    });

    const scriptLines = [
      "requires 1.4.0",
      `pyscript ${quoteSirilScriptPath(this.cfg.bridgeScriptPath)}`,
      "",
    ].join("\n");
    child.stdin?.write(scriptLines);
    child.stdin?.end();

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (exited) {
        throw new BifrostTransportError(
          "SIRIL_CLI_EXITED",
          `Headless siril-cli exited early (code=${String(exitCode)}). Output:\n${this.cliStderrTail.trim()}`,
        );
      }
      if (readySeen || existsSync(descriptorPath) || (process.platform !== "win32" && existsSync(endpoint))) {
        const probed = await probeBifrostEndpoint(endpoint, 500);
        if (probed.live) {
          return slot;
        }
      }
      await sleep(150);
    }

    await this.stopHeadlessCli();
    throw new BifrostTransportError(
      "SIRIL_CLI_TIMEOUT",
      `Timed out waiting for headless siril-cli bridge at ${endpoint}. Output:\n${this.cliStderrTail.trim()}`,
    );
  }

  async stopHeadlessCli(): Promise<boolean> {
    const child = this.cliChild;
    const slot = this.cliSlot;
    if (!child || child.exitCode !== null) {
      this.cliChild = null;
      this.cliSlot = null;
      return false;
    }
    if (slot !== null) {
      try {
        const bound = await this.client.bind(slot);
        await bound.request("bridge.shutdown", {}, { timeoutMs: 2_000 });
      } catch {}
    }
    const waitUntil = Date.now() + 2_000;
    while (child.exitCode === null && Date.now() < waitUntil) {
      await sleep(50);
    }
    if (child.exitCode === null) {
      try { child.kill("SIGTERM"); } catch {}
    }
    this.cliChild = null;
    this.cliSlot = null;
    this.client.close();
    return true;
  }

  async close(): Promise<void> {
    await this.stopHeadlessCli();
    this.client.close();
  }

  private async resolveActiveSlot(explicitInstanceId?: number): Promise<number> {
    if (explicitInstanceId !== undefined) return explicitInstanceId;
    if (this.pinnedInstanceId !== null) {
      const descEp = await readDescriptorEndpoint(instanceDescriptorPath(this.cfg.homeDir, this.pinnedInstanceId));
      const ep = descEp ?? instanceEndpoint(this.cfg.homeDir, this.pinnedInstanceId);
      const probed = await probeBifrostEndpoint(ep, 400);
      if (probed.live) return this.pinnedInstanceId;
    }

    const instances = await this.discoverInstances();
    const live = instances.filter((i) => i.live && i.compatible);

    // 1. Prefer Live Siril GUI instances over headless CLI workers!
    const liveGui = live.find((i) => i.runtime?.mode === "gui");
    if (liveGui) return liveGui.instanceId;

    // 2. Otherwise reuse any live headless CLI instance
    const liveCli = live[0];
    if (liveCli) return liveCli.instanceId;

    // 3. Auto-spawn headless siril-cli worker on demand
    if (this.cfg.autoSpawnCli) {
      return this.ensureHeadlessCli();
    }

    throw new BifrostTransportError(
      "RUNTIME_UNAVAILABLE",
      "No live Siril Bifrost instance found. Start Scripts -> Python Scripts -> Bifrost_Bridge.py inside Siril GUI, " +
        "or enable BIFROST_SIRIL_AUTO_SPAWN=1 for automatic headless siril-cli execution.",
    );
  }

  async bind(instanceId?: number): Promise<BifrostPort> {
    const slot = await this.resolveActiveSlot(instanceId);
    return this.client.bind(slot);
  }

  async request(
    operation: string,
    arguments_: JsonObject = {},
    options: BifrostRequestOptions = {},
  ): Promise<JsonValue> {
    const bound = await this.bind();
    return bound.request(operation, arguments_, options);
  }

  async submit(operation: string, arguments_: JsonObject = {}): Promise<BifrostSubmission> {
    const bound = await this.bind();
    if (!bound.submit) throw new Error("Bound Siril client does not support submit");
    return bound.submit(operation, arguments_);
  }

  async getRequestStatus(
    requestId: string,
    options?: { consume?: boolean },
  ): Promise<BifrostRequestStatus> {
    const bound = await this.bind();
    if (!bound.getRequestStatus) throw new Error("Bound Siril client does not support status queries");
    return bound.getRequestStatus(requestId, options);
  }

  async cancelRequest(requestId: string): Promise<BifrostCancelResult> {
    const bound = await this.bind();
    if (!bound.cancelRequest) throw new Error("Bound Siril client does not support cancel");
    return bound.cancelRequest(requestId);
  }
}
