import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  instanceDescriptorPath,
  instanceEndpoint,
  resolveBifrostConfig,
  resolveBifrostHome,
  resolveBifrostInstance,
} from "../build/bifrost/config.js";

test("Bifrost client defaults are cross-platform path-derived", () => {
  assert.equal(resolveBifrostHome({}, "/users/test"), path.join("/users/test", ".bifrost"));
  assert.equal(resolveBifrostHome({ BIFROST_HOME: "~/custom-bifrost" }, "/users/test"), path.resolve("/users/test", "custom-bifrost"));
  assert.equal(resolveBifrostInstance({}), 1);
  assert.equal(instanceDescriptorPath("/runtime", 3), path.resolve("/runtime", "instances", "3.json"));
  assert.equal(instanceEndpoint("/runtime", 3, "darwin"), path.resolve("/runtime", "instances", "3.sock"));
  assert.match(instanceEndpoint("C:\\Users\\test\\.bifrost", 2, "win32"), /^\\\\\.\\pipe\\bifrost-[0-9a-f]{16}-2$/);
});

test("Bifrost environment overrides have explicit names and validated positive integers", () => {
  const config = resolveBifrostConfig({
    SOTHIS_BIFROST_HOME: "/custom/bifrost",
    SOTHIS_BIFROST_INSTANCE: "4",
    SOTHIS_BIFROST_TIMEOUT_MS: "9000",
    BIFROST_CONNECT_TIMEOUT_MS: "750",
  });
  assert.equal(config.homeDir, path.resolve("/custom/bifrost"));
  assert.equal(config.instanceId, 4);
  assert.equal(config.defaultTimeoutMs, 9000);
  assert.equal(config.connectTimeoutMs, 750);
  assert.equal(resolveBifrostInstance({ SOTHIS_BIFROST_INSTANCE: "zero" }), 1);
  // Reject partially numeric strings like "30s" or "1.5" instead of silently truncating via parseInt.
  assert.equal(resolveBifrostConfig({ BIFROST_TIMEOUT_MS: "30s", BIFROST_INSTANCE: "1.5" }).defaultTimeoutMs, 150_000);
  assert.equal(resolveBifrostInstance({ BIFROST_INSTANCE: "1.5" }), 1);
  assert.throws(() => instanceEndpoint("/runtime", 0), /Invalid/);
  assert.throws(() => instanceDescriptorPath("/runtime", 0), /Invalid/);
});
