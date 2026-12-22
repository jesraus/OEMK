// Infer a floor stuck to one shoe only when there are two distinct, similar
// shins and an unusually wide, low extension on just one side.
export function clearFooting(data,w,h){
 const at=(x,y)=>data[(y*w+x)*4+3];
 let top=h,bottom=-1;
 for(let i=0;i<w*h;i++)if(data[i*4+3]>120){
   const y=Math.floor(i/w);top=Math.min(top,y);bottom=y;
 }
 const H=bottom-top;
 if(H<90)return 0;
 function bands(y){
   const ranges=[];
   let start=-1;
   for(let x=0;x<=w;x++){
     if(x<w&&at(x,y)>100){if(start<0)start=x}
     else if(start>=0){
       if(x-start>=H*0.025)ranges.push({c:(start+x)/2,d:x-start});
       start=-1;
     }
   }
   return ranges;
 }
 const anchors=[];
 for(let i=78;i<=86;i++){
   const a=bands(Math.round(top+H*i/100));
   if(a.length!==2)continue;
   const gap=a[1].c-a[0].c;
   if(gap<0.08*H||gap>0.39*H||Math.max(a[0].d,a[1].d)>Math.min(a[0].d,a[1].d)*1.55)continue;
   anchors.push(a);
 }
 if(anchors.length<5)return 0;
 const anchor=anchors[Math.floor(anchors.length/2)];
 const mid=(anchor[0].c+anchor[1].c)/2;
 const start=Math.floor(top+H*0.84);
 const rows=[[],[]], end=[0,0], extent=[0,0];
 for(let y=start;y<=bottom;y++)for(let side=0;side<2;side++){
   let lo=w,hi=-1, count=0;
   for(let x=side?Math.ceil(mid):0;x<(side?w:Math.ceil(mid));x++)if(at(x,y)>75){
     lo=Math.min(lo,x);hi=x;count++;
   }
   if(count<H*0.012)continue;
   rows[side][y]=[lo,hi];end[side]=y;
   extent[side]=Math.max(extent[side],side?hi-mid:mid-lo);
 }
 const bad=end[0]>end[1]?0:1, good=1-bad;
 if(end[good]<start+H*0.036 || end[bad]-end[good]<0.024*H ||
    extent[bad]<extent[good]*1.42 || extent[bad]-extent[good]<0.09*H)return 0;
 const pad=Math.max(2,Math.round(H*0.009));
 let removed=0;
 for(let y=start;y<h;y++){
   const ref=rows[good][Math.min(end[good],y)];
   if(!ref)continue;
   for(let x=bad?Math.ceil(mid):0;x<(bad?w:Math.ceil(mid));x++){
     if(!at(x,y))continue;
     const mirror=2*mid-x;
     if(y>end[good]+2||mirror<ref[0]-pad||mirror>ref[1]+pad){
       data[(y*w+x)*4+3]=0;removed++;
     }
   }
 }
 return removed;
}
