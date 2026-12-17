import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { compileScripts } from "../../tooling/bifrost/bundle.mjs";

const compiled = await compileScripts(), sessionId = "a".repeat(32);
function host() {
  const files = new Map();
  const context = vm.createContext({ File: {
    writeTextFile(path, data) { files.set(path, data); }, move(from, to) { files.set(to, files.get(from)); files.delete(from); },
  } });
  vm.runInContext(`
var target={id:"target",fullId:"target",uniqueId:"target-uid",historyIndex:3,canGoBackward:true,canGoForward:false,
  properties:["Observation:Test"],propertyValue:function(){return 42},stf:[[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1]],
  image:{width:20,height:20,numberOfChannels:3,isColor:true}};
target.processing={length:2,at:function(i){return{processId:function(){return i?"PixelMath":"ProcessContainer"},toSource:function(){return i?'P.expression="$T+24*Ha";':'initial source'}}}};
var window={isNull:false,mainView:target,previews:[],bitsPerSample:32,isFloatSample:true,filePath:"same.xisf",isModified:true,visible:true,hasAstrometricSolution:true};
var ImageWindow={windows:[window],activeWindow:window,windowById:function(id){return id==="target"?window:null}};
var View={viewById:function(id){return id==="target"?target:null}};
var executions=0;
class FutureProcess {
  constructor(){this.amount=1;}
  validate(){return this.amount>=0;}
  executeOn(v){++executions;++v.historyIndex;ImageWindow.windows.push({isNull:false,previews:[],mainView:{id:"output",fullId:"output",uniqueId:"output-uid",historyIndex:0}});return true;}
}
class FailingProcess extends FutureProcess {
  executeOn(v){super.executeOn(v);throw new Error("partial host failure")}
}
class RangeProcess extends FutureProcess {
  get limited(){return 1} set limited(x){if(x>1)throw new Error("out of range")}
}
`, context);
  vm.runInContext(compiled.source, context);
  let sequence = 0;
  function dispatch(operation, args = {}) {
    const id = "observation-" + (++sequence), receiptPath = "/receipt/" + id;
    context.request = JSON.stringify({ protocol: "bifrost/2", id, sessionId, operation, arguments: args });
    context.ctx = JSON.stringify({ id, receiptPath, runtime: { version: "0.1.0.11", buildId: "test", instanceId: 1, pid: 42, sessionId } });
    vm.runInContext("BifrostScripts.dispatch(request,JSON.parse(ctx))", context);
    return JSON.parse(files.get(receiptPath));
  }
  return { context, dispatch };
}

test("execution reports a newly created view and target history without guessing pixel equality", () => {
  const h = host(), r = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "view", viewId: "target" } });
  assert.equal(r.outcome, "succeeded");
  assert.equal(r.data.effects.created[0].viewUniqueId, "output-uid");
  assert.equal(r.data.effects.changed[0].before.historyPosition, 3);
  assert.equal(r.data.effects.changed[0].after.historyPosition, 4);
  assert.equal(r.data.effects.pixelEqualityChecked, false);
  assert.equal(r.data.provenance.sessionId, sessionId);
});

test("partial execution failures retain host error and observed side effects", () => {
  const r = host().dispatch("process.execute", { processId: "FailingProcess", target: { kind: "view", viewId: "target" } });
  assert.equal(r.execution, "finished");
  assert.match(r.error.message, /partial host failure/);
  assert.equal(r.error.details.phase, "execute");
  assert.equal(r.error.details.effects.created.length, 1);
});

test("parameter preflight exposes invalid values without executing or moving history", () => {
  const h = host();
  const valid = h.dispatch("process.validate", { processId: "FutureProcess", parameters: { amount: 0.5 } });
  assert.equal(valid.data.assignmentValid, true);
  assert.equal(valid.data.hostValid, true);
  assert.equal(valid.data.processExecuted, false);
  const invalid = h.dispatch("process.validate", { processId: "RangeProcess", parameters: { limited: 3 } });
  assert.equal(invalid.error.code, "PARAMETER_ASSIGNMENT_FAILED");
  assert.match(invalid.error.details.message, /out of range/);
  assert.equal(h.context.executions, 0);
  assert.equal(h.context.target.historyIndex, 3);
});

test("history pages include process sources without confusing container indices and undo positions", () => {
  const h = host(), first = h.dispatch("history.list", { viewId: "target", limit: 1 });
  assert.equal(first.data.entries[0].processId, "ProcessContainer");
  assert.equal(first.data.nextOffset, 1);
  assert.equal(first.data.position, 3);
  assert.equal(first.data.containerIndexIsHistoryPosition, false);
  const second = h.dispatch("history.list", { viewId: "target", offset: 1, sourceLimit: 100 });
  assert.match(second.data.entries[0].source, /24\*Ha/);
  assert.equal(second.data.nextOffset, null);
  assert.equal(h.context.target.historyIndex, 3);
});

test("image inspection reports lifetime, save state and explicitly requested metadata", () => {
  const r = host().dispatch("image.describe", { imageId: "target", propertyIds: ["Observation:Test"] });
  assert.equal(r.outcome, "succeeded");
  assert.equal(r.data.viewUniqueId, "target-uid");
  assert.equal(r.data.modified, true);
  assert.equal(r.data.active, true);
  assert.equal(r.data.properties[0].value, 42);
  assert.equal(r.data.stf.length, 4);
});
