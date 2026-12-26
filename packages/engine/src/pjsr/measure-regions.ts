export interface MeasurementRegion { name: string; rect: [number, number, number, number]; }

/** Sample all views on the same coordinate grid within a single host call; does not infer registration or visual quality. */
export function regionsScript(viewIds: string[], regions: MeasurementRegion[], targetSamples: number, maskViewId?: string): string {
  return `(function(){
var ids=${JSON.stringify(viewIds)},regions=${JSON.stringify(regions)},budget=${targetSamples};
function getView(id){var v=View.viewById(id);if(!v||v.isNull)throw new Error("View not found: "+id);return v;}
function isFin(x){return typeof x==="number"&&isFinite(x);}
function isInt(x){return isFin(x)&&Math.floor(x)===x;}
var views=ids.map(getView),W=views[0].image.width,H=views[0].image.height;
var maskId=${JSON.stringify(maskViewId ?? null)},mask=maskId?getView(maskId):null;
views.concat(mask?[mask]:[]).forEach(function(v){if(v.image.width!==W||v.image.height!==H)throw new Error("Region comparison requires matching image dimensions");});
if(mask&&mask.image.numberOfChannels!==1)throw new Error("Mask must have one channel");
function identity(v){return {viewId:v.fullId,viewUniqueId:v.uniqueId,historyPosition:v.historyIndex};}
function summarize(a){
  if(!a.length)return {count:0,mean:null,median:null,stdDev:null,p10:null,p90:null,relativeStdDev:null};
  var n=0,mean=0,m2=0;for(var i=0;i<a.length;++i){var d=a[i]-mean;mean+=d/(++n);m2+=d*(a[i]-mean);}
  a.sort(function(x,y){return x-y;});
  function q(p){var x=(a.length-1)*p,l=Math.floor(x),h=Math.ceil(x);return a[l]+(a[h]-a[l])*(x-l);}
  var sd=Math.sqrt(m2/n);return {count:n,mean:mean,median:q(0.5),stdDev:sd,p10:q(0.1),p90:q(0.9),relativeStdDev:mean!==0?sd/Math.abs(mean):null};
}
var result=[];
for(var ri=0;ri<regions.length;++ri){
  var region=regions[ri],r=region.rect;
  if(r.some(function(x){return !isInt(x);})||r[0]<0||r[1]<0||r[2]>W||r[3]>H||r[0]>=r[2]||r[1]>=r[3])throw new Error("Invalid region: "+region.name);
  var stride=Math.max(1,Math.ceil(Math.sqrt((r[2]-r[0])*(r[3]-r[1])/budget)));
  var measured=[];
  for(var vi=0;vi<views.length;++vi){
    var v=views[vi],im=v.image,channels=[],lum=[],saturation=[],clipped=0,black=0,invalid=0,total=0;
    var offsets=[1,4,16],detail=[[],[],[]];
    for(var c=0;c<im.numberOfChannels;++c)channels.push([]);
    function luminance(x,y){var s=0,n=im.isColor?3:1;for(var k=0;k<n;++k)s+=im.sample(x,y,k);return s/n;}
    for(var y=r[1];y<r[3];y+=stride)for(var x=r[0];x<r[2];x+=stride){
      ++total;var values=[];for(var c=0;c<channels.length;++c)values.push(im.sample(x,y,c));
      if(values.some(function(value){return !isFin(value);})){++invalid;continue;}
      var nominal=values.slice(0,im.isColor?3:1);
      var hi=Math.max.apply(null,nominal),lo=Math.min.apply(null,nominal);
      if(hi>=1)++clipped;if(lo<=0)++black;
      for(var c=0;c<channels.length;++c)channels[c].push(values[c]);
      var l=nominal.reduce(function(sum,value){return sum+value;},0)/nominal.length;lum.push(l);
      if(im.isColor&&hi>0)saturation.push((hi-lo)/hi);
      for(var di=0;di<offsets.length;++di){var d=offsets[di];
        if(x+d<r[2]){var neighbor=luminance(x+d,y);if(isFin(neighbor))detail[di].push(Math.abs(l-neighbor));}
        if(y+d<r[3]){var neighbor=luminance(x,y+d);if(isFin(neighbor))detail[di].push(Math.abs(l-neighbor));}
      }
    }
    var stats=summarize(lum),baseline=measured.length?measured[0].luminance:null;
    measured.push({source:identity(v),sampleCount:total,invalidSamples:invalid,
      channels:channels.map(function(a,index){return {channel:index,statistics:summarize(a)};}),luminance:stats,
      saturation:im.isColor?summarize(saturation):null,
      clipping:{whiteSamples:clipped,blackSamples:black,validSamples:lum.length,whiteFraction:lum.length?clipped/lum.length:null,blackFraction:lum.length?black/lum.length:null},
      detail:detail.map(function(a,index){return {offsetPixels:offsets[index],absoluteDifference:summarize(a)};}),
      deltaFromFirst:baseline?{mean:stats.mean!==null&&baseline.mean!==null?stats.mean-baseline.mean:null,
        relativeStdDev:stats.relativeStdDev!==null&&baseline.relativeStdDev!==null?stats.relativeStdDev-baseline.relativeStdDev:null}:null});
  }
  var maskStats=null;
  if(mask){var values=[],positive=0,maskInvalid=0;
    for(var y=r[1];y<r[3];y+=stride)for(var x=r[0];x<r[2];x+=stride){var m=mask.image.sample(x,y,0);if(!isFin(m)){++maskInvalid;continue;}values.push(m);if(m>0)++positive;}
    maskStats={source:identity(mask),statistics:summarize(values),invalidSamples:maskInvalid,positiveFraction:values.length?positive/values.length:null};
  }
  result.push({name:region.name,rect:r,stride:stride,views:measured,mask:maskStats});
}
return JSON.stringify({method:"fixed-region-grid/v1",alignmentVerified:false,geometry:{width:W,height:H},regions:result,
  note:"Sampled diagnostics, not pixel equality or an automatic quality verdict. Detail is absolute luminance difference at native-pixel offsets."});
})()`;
}
