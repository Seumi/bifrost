import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import {
  resolveSasproConfig,
  resolveSasproHome,
  type SasproRuntimeConfig,
} from "./saspro-config.js";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface SasproSessionStatus {
  homeDir: string;
  sasproBinaryPath: string | null;
  bridgeScriptPath: string;
  userScriptsDir: string;
  autoAttachGui: boolean;
  pinnedInstanceId: number | null;
  instances: BifrostInstanceInfo[];
}

export interface SasproCliResult {
  ok: boolean;
  exitCode: number | null;
  args: string[];
  stdout: string;
  stderr: string;
  elapsedMs: number;
}

const ALLOWED_CLI_SUBCOMMANDS = new Set([
  "process",
  "cc",
  "solve",
  "quickstack",
  "stack",
  "report",
  "--version",
  "--help",
]);

/**
 * Dual-capability BifrostPort for Seti Astro Suite Pro 2.x:
 * 1. Zero-click Live GUI auto-attach via `SetiAstroSuitePro --run-script <bridge>`
 *    (returns exit 0 immediately while the bifrost/2 IPC bridge stays alive inside
 *    SASpro's PyQt6 main loop at ~2ms RTT).
 * 2. Direct headless CLI execution (`runCli`) for `process`, `cc`, `solve`,
 *    `quickstack`, `stack`, and `report` even when the SASpro GUI is closed.
 */
export class SasproSessionManager implements BifrostPort {
  private readonly cfg: SasproRuntimeConfig;
  private readonly client: BifrostClient;
  private pinnedInstanceId: number | null;
  private attaching: Promise<number> | null = null;

  constructor(overrides: Partial<SasproRuntimeConfig> = {}) {
    this.cfg = { ...resolveSasproConfig(), ...overrides };
    this.pinnedInstanceId = this.cfg.instanceId ?? null;
    this.client = new BifrostClient({
      homeDir: this.cfg.homeDir,
      instanceId: this.pinnedInstanceId ?? this.cfg.defaultSlot,
      connectTimeoutMs: this.cfg.connectTimeoutMs,
      defaultTimeoutMs: this.cfg.defaultTimeoutMs,
    });
  }

  getHomeDir(): string {
    return this.cfg.homeDir;
  }

  getConfig(): SasproRuntimeConfig {
    return this.cfg;
  }

  selectInstance(instanceId: number | null): void {
    this.pinnedInstanceId = instanceId;
    if (instanceId !== null) this.client.setInstance(instanceId);
  }

  async discoverInstances(): Promise<BifrostInstanceInfo[]> {
    return discoverBifrostInstances(this.cfg.homeDir, Math.min(this.cfg.connectTimeoutMs, 600));
  }

  async status(): Promise<SasproSessionStatus> {
    const instances = await this.discoverInstances();
    return {
      homeDir: this.cfg.homeDir,
      sasproBinaryPath: this.cfg.sasproBinaryPath,
      bridgeScriptPath: this.cfg.bridgeScriptPath,
      userScriptsDir: this.cfg.userScriptsDir,
      autoAttachGui: this.cfg.autoAttachGui,
      pinnedInstanceId: this.pinnedInstanceId,
      instances,
    };
  }

  async attachGui(slotOverride?: number): Promise<number> {
    if (this.attaching) return this.attaching;
    const promise = this.attachGuiInternal(slotOverride);
    this.attaching = promise;
    try {
      return await promise;
    } finally {
      if (this.attaching === promise) this.attaching = null;
    }
  }

  private async attachGuiInternal(slotOverride?: number): Promise<number> {
    if (!this.cfg.sasproBinaryPath || !existsSync(this.cfg.sasproBinaryPath)) {
      throw new BifrostTransportError(
        "SASPRO_NOT_FOUND",
        "Seti Astro Suite Pro binary could not be located. Install Seti Astro Suite Pro >= 2.0 or set BIFROST_SASPRO_BIN.",
      );
    }
    if (!existsSync(this.cfg.bridgeScriptPath)) {
      throw new BifrostTransportError(
        "SASPRO_BRIDGE_NOT_FOUND",
        `Bifrost SASpro bridge script not found at ${this.cfg.bridgeScriptPath}.`,
      );
    }

    const defaultHome = resolveSasproHome();
    const needsCustomBootstrap =
      this.cfg.homeDir !== defaultHome || slotOverride !== undefined || this.cfg.defaultSlot !== 1;
    let scriptToRun = this.cfg.bridgeScriptPath;
    let tempBootstrap: string | null = null;

    if (needsCustomBootstrap) {
      tempBootstrap = join(tmpdir(), `bifrost-saspro-attach-${randomUUID()}.py`);
      const targetSlot = slotOverride ?? this.cfg.defaultSlot;
      const source = [
        "import importlib.util, os, sys",
        `bridge_path = ${JSON.stringify(this.cfg.bridgeScriptPath)}`,
        "bridge_dir = os.path.dirname(bridge_path)",
        "if bridge_dir not in sys.path: sys.path.insert(0, bridge_dir)",
        "def run(ctx):",
        "    spec = importlib.util.spec_from_file_location('_bifrost_saspro_bridge', bridge_path)",
        "    mod = importlib.util.module_from_spec(spec)",
        "    sys.modules[spec.name] = mod",
        "    spec.loader.exec_module(mod)",
        `    return mod.run(ctx, home_dir=${JSON.stringify(this.cfg.homeDir)}, slot=${JSON.stringify(targetSlot)})`,
        "",
      ].join("\n");
      await writeFile(tempBootstrap, source, "utf8");
      scriptToRun = tempBootstrap;
    }

    try {
      const procRes = await this.execBinary(["--run-script", scriptToRun], 15_000);
      if (procRes.exitCode === 3) {
        throw new BifrostTransportError(
          "SASPRO_GUI_NOT_RUNNING",
          "Seti Astro Suite Pro GUI is not currently running (exit 3). Launch Seti Astro Suite Pro for interactive GUI tools, " +
            "or use `run_saspro_cli` for headless CLI processing (`process`, `cc`, `solve`, `quickstack`, `stack`).",
        );
      }
      if (procRes.exitCode === 4) {
        throw new BifrostTransportError(
          "SASPRO_SCRIPT_BUSY",
          "Seti Astro Suite Pro is currently busy running another script (exit 4). Retry once it finishes.",
        );
      }
      if (procRes.exitCode === 5) {
        throw new BifrostTransportError(
          "SASPRO_VERSION_UNSUPPORTED",
          "Seti Astro Suite Pro 2.0+ is required for Bifrost live script bridge support (exit 5).",
        );
      }
      if (procRes.exitCode !== 0) {
        const detail = (procRes.stderr || procRes.stdout).trim();
        throw new BifrostTransportError(
          "SASPRO_ATTACH_FAILED",
          `Failed to attach Bifrost bridge to Seti Astro Suite Pro (exit ${String(procRes.exitCode)}): ${detail}`,
        );
      }

      // Parse ready payload if printed to stdout
      let reportedSlot: number | null = null;
      const readyMatch = procRes.stdout.match(/BIFROST_SASPRO_READY\s+(\{.*\})/);
      if (readyMatch) {
        try {
          const parsed = JSON.parse(readyMatch[1]!) as { instanceId?: unknown };
          if (typeof parsed.instanceId === "number" && parsed.instanceId > 0) {
            reportedSlot = parsed.instanceId;
          }
        } catch {}
      }

      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (reportedSlot !== null) {
          const ep = instanceEndpoint(this.cfg.homeDir, reportedSlot);
          const probed = await probeBifrostEndpoint(ep, 400);
          if (probed.live) return reportedSlot;
        }
        const instances = await this.discoverInstances();
        const live = instances.find((i) => i.live && i.compatible);
        if (live) return live.instanceId;
        await sleep(100);
      }

      throw new BifrostTransportError(
        "SASPRO_ATTACH_TIMEOUT",
        `Bifrost bridge script ran in SASpro but no live bifrost/2 socket appeared under ${this.cfg.homeDir}.`,
      );
    } finally {
      if (tempBootstrap) {
        await unlink(tempBootstrap).catch(() => {});
      }
    }
  }

  async detachBridge(instanceId?: number): Promise<boolean> {
    const instances = await this.discoverInstances();
    const live = instanceId !== undefined
      ? instances.find((i) => i.live && i.instanceId === instanceId)
      : instances.find((i) => i.live && i.compatible);
    if (!live) return false;
    try {
      const bound = await this.client.bind(live.instanceId);
      await bound.request("bridge.shutdown", {}, { timeoutMs: 2_000 });
      this.client.close();
      return true;
    } catch {
      this.client.close();
      return false;
    }
  }

  async runCli(args: string[], timeoutMs = this.cfg.defaultTimeoutMs): Promise<SasproCliResult> {
    if (!this.cfg.sasproBinaryPath || !existsSync(this.cfg.sasproBinaryPath)) {
      throw new BifrostTransportError(
        "SASPRO_NOT_FOUND",
        "Seti Astro Suite Pro binary could not be located. Install Seti Astro Suite Pro >= 2.0 or set BIFROST_SASPRO_BIN.",
      );
    }
    if (!args.length) {
      throw new Error("At least one Seti Astro Suite Pro CLI argument is required (e.g. ['process', 'list']).");
    }
    const sub = args[0]!;
    if (!ALLOWED_CLI_SUBCOMMANDS.has(sub)) {
      throw new Error(
        `Unsupported SASpro CLI subcommand '${sub}'. Allowed subcommands: ${[...ALLOWED_CLI_SUBCOMMANDS].join(", ")}`,
      );
    }
    return this.execBinary(args, timeoutMs);
  }

  private execBinary(args: string[], timeoutMs: number): Promise<SasproCliResult> {
    const bin = this.cfg.sasproBinaryPath!;
    const started = Date.now();
    return new Promise((resolvePromise, reject) => {
      const child = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          BIFROST_SASPRO_HOME: this.cfg.homeDir,
        },
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGTERM"); } catch {}
      }, Math.max(1_000, timeoutMs));

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = (stdout + chunk.toString("utf8")).slice(-200_000);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-200_000);
      });
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(new BifrostTransportError("SASPRO_SPAWN_ERROR", `Failed to launch ${bin}: ${err.message}`));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new BifrostTransportError(
            "SASPRO_CLI_TIMEOUT",
            `Seti Astro Suite Pro CLI command timed out after ${timeoutMs}ms: ${args.join(" ")}`,
          ));
          return;
        }
        resolvePromise({
          ok: code === 0,
          exitCode: code,
          args,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          elapsedMs: Date.now() - started,
        });
      });
    });
  }

  async close(): Promise<void> {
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
    const live = instances.find((i) => i.live && i.compatible);
    if (live) return live.instanceId;

    if (this.cfg.autoAttachGui && this.cfg.sasproBinaryPath) {
      return this.attachGui();
    }

    throw new BifrostTransportError(
      "RUNTIME_UNAVAILABLE",
      "No live Seti Astro Suite Pro Bifrost bridge found. Launch Seti Astro Suite Pro 2.0+ (Bifrost attaches automatically) " +
        "or run Scripts -> Bifrost -> Bifrost Bridge inside SASpro.",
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
    if (!bound.submit) throw new Error("Bound SASpro client does not support submit");
    return bound.submit(operation, arguments_);
  }

  async getRequestStatus(
    requestId: string,
    options?: { consume?: boolean },
  ): Promise<BifrostRequestStatus> {
    const bound = await this.bind();
    if (!bound.getRequestStatus) throw new Error("Bound SASpro client does not support status queries");
    return bound.getRequestStatus(requestId, options);
  }

  async cancelRequest(requestId: string): Promise<BifrostCancelResult> {
    const bound = await this.bind();
    if (!bound.cancelRequest) throw new Error("Bound SASpro client does not support cancel");
    return bound.cancelRequest(requestId);
  }
}
