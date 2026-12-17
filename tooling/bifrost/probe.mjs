import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "./config.mjs";
import { createProbeClient } from "./client.mjs";

export async function smokeRuntime(client, { directory = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-smoke-")) } = {}) {
  const name = "BfSmoke_" + crypto.randomBytes(8).toString("hex");
  const openedName = name + "_opened";
  const owned = [];
  const stages = [];
  let primaryFailure;
  const request = async (operation, args) => {
    const data = await client.request(operation, args);
    stages.push(operation);
    return data;
  };
  const evaluate = async (code) => (await request("script.evaluate", { code })).value;
  const mean = (id) => evaluate(`View.viewById(${JSON.stringify(id)}).image.mean()`);
  const closeOwned = async (item) => {
    await client.request("script.evaluate", { code:
      `var __owned=ImageWindow.windows;for(var __i=0;__i<__owned.length;++__i){var __w=__owned[__i];if(!__w.isNull&&__w.mainView.uniqueId===${JSON.stringify(item.uniqueId)}){__w.forceClose();break;}} true;` });
  };
  try {
    const runtime = await request("runtime.describe", {});
    await request("image.list", {});
    const created = await evaluate(`var __w=new ImageWindow(64,48,3,32,true,true,${JSON.stringify(name)});var __v=__w.mainView;__v.beginProcess();try{__v.image.fill(0.1);}finally{__v.endProcess();}({imageId:__v.id,uniqueId:__v.uniqueId});`);
    owned.push(created);
    const image = await request("image.describe", { imageId: created.imageId });
    if (image.geometry.width !== 64 || image.geometry.height !== 48) throw new Error("Synthetic image geometry mismatch");
    await request("process.describe", { processId: "PixelMath" });
    const checkpoint = (await request("history.checkpoint", { viewId: created.imageId })).checkpoint;
    await request("process.execute", { processId: "PixelMath", target: { kind: "view", viewId: created.imageId }, parameters: {
      expression: "$T+0.1", useSingleExpression: true, createNewImage: false, rescale: false, truncate: false
    } });
    const after = await request("history.describe", { viewId: created.imageId });
    const changedMean = await mean(created.imageId);
    if (Math.abs(changedMean - 0.2) > 1e-5) throw new Error("Generic process did not change synthetic pixels as expected");
    await request("history.restore", { checkpoint });
    if (Math.abs((await mean(created.imageId)) - 0.1) > 1e-5) throw new Error("History checkpoint did not restore the tested position");
    await request("history.seek", { viewId: created.imageId, position: after.position });
    const file = path.join(directory, "roundtrip.xisf");
    await request("image.save", { imageId: created.imageId, path: file });
    const opened = await request("image.open", { path: file, imageId: openedName, visible: false });
    for (const entry of opened.images) {
      const identity = await evaluate(`({imageId:${JSON.stringify(entry.id)},uniqueId:View.viewById(${JSON.stringify(entry.id)}).uniqueId})`);
      owned.push(identity);
    }
    if (opened.images.length !== 1 || Math.abs((await mean(opened.images[0].id)) - 0.2) > 1e-5)
      throw new Error("XISF round-trip pixels mismatch");
    const copy = owned.at(-1);
    // Verify the view lifetime before closing so a user-reused name does not close the wrong window.
    const currentIdentity = await evaluate(`View.viewById(${JSON.stringify(copy.imageId)}).uniqueId`);
    if (currentIdentity !== copy.uniqueId) throw new Error("Owned smoke image lifetime changed");
    await request("image.close", { imageId: copy.imageId, discardUnsavedChanges: true });
    owned.pop();
    return { passed: true, runtime: runtime.runtime, operations: [...new Set(stages)].sort(), syntheticMean: changedMean, roundTrip: true, directory };
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    // Clean up only owned windows matching a verified uniqueId; never auto-retry the original operation after a timeout.
    const failures = [];
    for (const item of owned.reverse()) {
      try { await closeOwned(item); } catch (error) { failures.push(error.message); }
    }
    if (failures.length) {
      const message = "Smoke cleanup requires inspection: " + failures.join("; ");
      if (primaryFailure) { primaryFailure.cleanupFailures = failures; console.error(message); }
      else throw new Error(message);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = resolveConfig();
    const argument = process.argv.find((arg) => arg.startsWith("--endpoint="));
    const instance = process.argv.find((arg) => arg.startsWith("--instance="))?.slice(11) ?? "1";
    if (!/^\d+$/.test(instance)) throw new Error("Instance must be a numeric slot");
    const target = argument ? argument.slice(11) : path.join(config.spoolHome, "instances", `${instance}.json`);
    const client = await createProbeClient(target);
    const report = process.argv.includes("--smoke") ? await smokeRuntime(client) : {
      runtime: await client.request("runtime.describe", {}), images: await client.request("image.list", {})
    };
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
