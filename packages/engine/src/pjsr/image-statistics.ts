export function imageStatisticsScript(viewId: string): string {
  return `(function(){
var view=View.viewById(${JSON.stringify(viewId)});
if(view===null||view.isNull) return JSON.stringify({error:"View not found: "+${JSON.stringify(viewId)}});
var image=view.image;
var names=image.isColor?["Red","Green","Blue"]:["Gray"];
var statistics=[];
image.pushSelections();
try {
  image.resetSelections();
  for(var channel=0;channel<image.numberOfChannels;++channel){
    image.selectedChannel=channel;
    statistics.push({channel:channel,channelName:channel<names.length?names[channel]:"Channel_"+channel,
      mean:image.mean(),median:image.median(),stdDev:image.stdDev(),min:image.minimum(),max:image.maximum()});
  }
} finally { image.popSelections(); }
return JSON.stringify({viewId:${JSON.stringify(viewId)},statistics:statistics});
})()`;
}
