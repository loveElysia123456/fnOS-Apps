/** Conservative image-only line proposal. This is not semantic sky segmentation. */
export function estimateHorizon(image) {
  const { width: w, height: h, data } = image || {};
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 64 || h < 48 || !data || data.length !== w*h*4) return null;
  const gray=new Float32Array(w*h);
  for(let i=0;i<gray.length;i++) gray[i]=0.299*data[i*4]+0.587*data[i*4+1]+0.114*data[i*4+2];
  const candidates=[];
  // Hough-like weighted voting, limited to visually plausible near-horizontal lines.
  const edges=[];
  for(let y=Math.max(2,Math.floor(h*.12));y<Math.min(h-2,Math.ceil(h*.88));y+=2) {
    for(let x=2;x<w-2;x+=2) {
      const gx=(gray[(y-1)*w+x+1]+2*gray[y*w+x+1]+gray[(y+1)*w+x+1])-(gray[(y-1)*w+x-1]+2*gray[y*w+x-1]+gray[(y+1)*w+x-1]);
      const gy=(gray[(y+1)*w+x-1]+2*gray[(y+1)*w+x]+gray[(y+1)*w+x+1])-(gray[(y-1)*w+x-1]+2*gray[(y-1)*w+x]+gray[(y-1)*w+x+1]);
      if(Math.abs(gy)>50 && Math.abs(gy)>Math.abs(gx)*0.55) edges.push({x,y,gx,gy});
    }
  }
  if(edges.length < w*.4) return null;
  const binCount=h*3;
  for(let angle=-30;angle<=30;angle+=1) {
    const slope=Math.tan(angle*Math.PI/180), scores=new Float32Array(binCount), counts=new Uint16Array(binCount), coverage=new Uint16Array(binCount), signs=new Float32Array(binCount);
    for(const e of edges) {
      const bin=Math.round((e.y-slope*(e.x-w/2))/2)*2+h;
      if(bin<0||bin>=binCount) continue;
      // Edge should point roughly normal to this line.
      const normal=Math.abs(e.gy-slope*e.gx), tangent=Math.abs(e.gx+slope*e.gy);
      if(normal<50 || normal<tangent*.9) continue;
      scores[bin]+=Math.min(normal,300); counts[bin]++; signs[bin]+=Math.sign(e.gy); coverage[bin] |= 1 << Math.min(11,Math.floor(e.x*12/w));
    }
    for(let i=0;i<binCount;i++) {
      if(counts[i]<w*.13) continue;
      let bits=coverage[i], span=0; while(bits){span+=bits&1;bits>>>=1;}
      if(span<8 || Math.abs(signs[i])/counts[i]<.35) continue;
      const score=scores[i]*Math.min(span/10,1)*Math.abs(signs[i])/counts[i];
      candidates.push({angle,score,coverage:span/12,offset:i-h});
    }
  }
  candidates.sort((a,b)=>b.score-a.score);
  const best=candidates[0];
  if(!best || best.score < w*8) return null;
  // A competing substantially different angle means the scene is ambiguous.
  const rival=candidates.find(c=>Math.abs(c.angle-best.angle)>=6 && (Math.abs(c.offset-best.offset)>=h*.12 || Math.abs(c.angle-best.angle)>=10));
  if(rival && rival.score > best.score*.85) return null;
  const confidence=Math.min(1,best.coverage*(rival ? Math.max(.3,1-rival.score/best.score) : .85));
  return { angle:best.angle, confidence, coverage:best.coverage, score:best.score };
}

/** Require at least three distinct sampled frames and a strong angular consensus. */
export function aggregateHorizons(candidates) {
  const valid=(candidates||[]).filter(c=>c && Number.isFinite(c.angle) && Number.isFinite(c.confidence) && c.confidence>=.5 && Math.abs(c.angle)<=30);
  if(valid.length<3 || valid.length < Math.ceil((candidates?.length || 0)*.6)) return null;
  const sorted=valid.map(c=>c.angle).sort((a,b)=>a-b), median=sorted[Math.floor(sorted.length/2)];
  const inliers=valid.filter(c=>Math.abs(c.angle-median)<=3);
  if(inliers.length < 3 || inliers.length < Math.ceil(valid.length*.8)) return null;
  const mean=inliers.reduce((sum,c)=>sum+c.angle,0)/inliers.length;
  return { angle:Math.round(mean*10)/10, accepted:inliers.length, total:candidates.length, confidence:Math.min(...inliers.map(c=>c.confidence)) };
}
