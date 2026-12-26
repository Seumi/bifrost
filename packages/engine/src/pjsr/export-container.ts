/** Delegate XPSM parameter serialization to the host, including nested containers, tables, enums, and strings. */
export function exportContainerScript(
  viewId: string, outputPath: string, iconName: string, fromIndex = 0, toIndex?: number,
): string {
  return `(function(){
var view=View.viewById(${JSON.stringify(viewId)});
if(!view||view.isNull) throw new Error("View not found");
var history=view.processing,total=history.length;
var from=${fromIndex},to=${toIndex ?? "total"};
function isInt(n){return typeof n==="number"&&isFinite(n)&&Math.floor(n)===n;}
if(!isInt(from)||!isInt(to)||from<0||to>total||from>=to)
  throw new Error("Invalid non-empty history slice ["+from+","+to+") of "+total);
var name=${JSON.stringify(iconName)};
if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("iconName must be a valid identifier");
var container=new ProcessContainer,ids=[];
for(var i=from;i<to;++i){
  var process=history.at(i);container.add(process);ids.push(process.processId());
}
// Matches official WBPP: native XPSM serializer with NoTimeInfo|NoReadOnlyParams|NoDescription flags.
var body=container.toSource("XPSM 1.0",name+"_inst",0,15).trim();
var root=/^<instance\\b[^>]*\\bid="([A-Za-z_][A-Za-z0-9_]*)"/.exec(body);
if(!root) throw new Error("Host XPSM serializer did not return an identified root instance");
var xml='<?xml version="1.0" encoding="UTF-8"?>\\n'+
  '<xpsm version="1.0" xmlns="http://www.pixinsight.com/xpsm">\\n'+body+'\\n'+
  '<icon id="'+name+'" instance="'+root[1]+'" xpos="16" ypos="16" workspace="Workspace01"/>\\n</xpsm>\\n';
File.writeTextFile(${JSON.stringify(outputPath)},xml);
return JSON.stringify({path:${JSON.stringify(outputPath)},count:ids.length,processes:ids,fromIndex:from,toIndex:to,
  serializer:"host-xpsm",source:{viewId:view.fullId,viewUniqueId:view.uniqueId,historyPosition:view.historyIndex}});
})()`;
}
