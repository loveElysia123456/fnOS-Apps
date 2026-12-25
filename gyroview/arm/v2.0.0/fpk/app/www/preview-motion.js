// Keep the framing in the camera's upright coordinate system. Never integrate
// yaw into the user's view. A crop/roll on the final canvas would break panning.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const norm = v => Math.sqrt(dot(v,v));
const unit = v => {
  const n = norm(v);
  return n > 1e-6 ? v.map(x => x/n) : null;
};
const blend = (a,b,t) => unit(a.map((v,i) => v*(1-t)+b[i]*t)) ?? a;
const smooth = (x,a,b) => {
  const f=clamp((x-a)/(b-a),0,1);
  return f*f*(3-2*f);
};

// On a banked turn the accelerometer measures the resultant of gravity
// and lateral acceleration. In an inertial frame a sustained yaw has a
// stable axis. Only trust that axis when projecting the measured force
// onto it agrees with 1 g, and discount unstable/accelerating intervals.
function weightTurns(bins) {
  let turns=0;
  for (let i=0;i<bins.length;i++) {
    const b=bins[i],mean=[0,0,0],rate=[0,0,0];
    let n=0, energy=0;
    for (let j=Math.max(i-14,0);j<=Math.min(i+14,bins.length-1);j++) {
      const d=bins[j],delta=(d.t-b.t)/.92;
      if (Math.abs(delta)>=1) continue;
      const w=1-delta*delta;
      n+=w;
      energy+=w*dot(d.spin,d.spin);
      for (let k=0;k<3;k++) {
        mean[k]+=w*d.raw[k];
        rate[k]+=w*d.spin[k];
      }
    }
    const force=mean.map(v=>v/n),magnitude=norm(force),speed=norm(rate)/n;
    b.force=force;
    const consistency=speed/Math.sqrt(energy/n+1e-8);
    const turn=smooth(speed,.07,.26);
    const deviation=Math.abs(magnitude-1);
    b.turn=turn*smooth(consistency,.45,.84);
    b.weight*=1/(1+(deviation/.065)**2)/(1+turn*6);
    const axis=unit(rate);
    if (!axis || !turn || magnitude<=1.012 || n<5) continue;
    const vertical=dot(axis,force);
    if (vertical<0) for(let k=0;k<3;k++) axis[k]*=-1;
    const reliability=turn*smooth(consistency,.56,.88)*smooth(magnitude,1.012,1.066)*
      (1-smooth(Math.abs(Math.abs(vertical)-1),.025,.10))*smooth(dot(axis,b.down),.56,.79);
    if (reliability>0) {
      b.down=blend(b.down,axis,reliability);
      b.weight+=.55*reliability;
      if (reliability>.5) turns++;
    }
  }
  return turns;
}

// Over a long bend the lateral force sweeps an arc. Find the normal to its
// plane in the inertial frame, regularized towards the gyro/acceleration prior.
// Weak motion or significant vertical acceleration must not drive the fit.
function refineBend(bins,first,end,t,prior) {
  let total=0, turns=0, x=0,y=0,z=0, xx=0,yy=0,zz=0,xy=0,xz=0,yz=0;
  for (let i=first;i<end;i++) {
    const b=bins[i], f=b.force;
    const w=1-((b.t-t)/7)**2;
    const a=w*f[0],c=w*f[1],d=w*f[2];
    total+=w; turns+=w*b.turn;
    x+=a; y+=c; z+=d;
    xx+=a*f[0]; xy+=a*f[1]; xz+=a*f[2];
    yy+=c*f[1]; yz+=c*f[2]; zz+=d*f[2];
  }
  if (total<12 || turns<total*.14) return prior;
  x/=total;y/=total;z/=total;
  xx=xx/total-x*x; xy=xy/total-x*y; xz=xz/total-x*z;
  yy=yy/total-y*y; yz=yz/total-y*z; zz=zz/total-z*z;
  const spread=xx+yy+zz;
  const ridge=.003;
  xx+=ridge;yy+=ridge;zz+=ridge;
  const [i,j,k]=prior;
  const n=unit([(yy*zz-yz*yz)*i+(xz*yz-xy*zz)*j+(xy*yz-xz*yy)*k,
    (xz*yz-xy*zz)*i+(xx*zz-xz*xz)*j+(xy*xz-xx*yz)*k,
    (xy*yz-xz*yy)*i+(xy*xz-xx*yz)*j+(xx*yy-xy*xy)*k]);
  if (!n) return prior;
  const trust=smooth(turns/total,.14,.45)*smooth(spread,.009,.05)*
    smooth(dot(n,prior),.89,.973)*(1-smooth(Math.abs(dot(n,[x,y,z])-1),.025,.075));
  return blend(prior,n,trust);
}

function nearestPair(samples, t) {
  let lo = 0, hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].t < t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo], b = samples[hi];
  return [a,b,clamp((t-a.t)/(b.t-a.t || 1),0,1)];
}

// Estimate down after compensating for camera rotation. Vibrating mounts
// can have very few individual 0.9..1.1 g samples. Average *vectors* first,
// then reject high acceleration and isolated outliers, not entire recordings.
export function gravityWindow(track, timeOf, m) {
  const bins = [], knots = [];
  let q = [0,0,0,1], last, lastRate, bin;
  function finish() {
    if (!bin || !bin.n) return;
    const v = bin.sum.map(x => x/bin.n), length = norm(v);
    if (length < 0.32 || length > 2.5) return;
    const weight = Math.min(1,bin.n/4)/(1+((length-1)/0.32)**2);
    bins.push({t:bin.time/bin.n, down:unit(v), raw:v, weight, spin:bin.spin.map(x=>x/bin.n)});
  }
  for (let i=0; i<track.length; i++) {
    const sample = track.sampleAt(i), t = timeOf(sample.captureTime);
    if (!Number.isFinite(t) || t <= last) continue;
    const rate = m.body(sample.angularVelocity);
    if (last !== undefined) {
      const dt = Math.min(t-last,0.05);
      q = m.turn(q, rate.map((v,j) => (v+lastRate[j])*0.5), dt);
    }
    last = t;
    lastRate = rate;
    if (!knots.length || t-knots.at(-1).t >= 0.012 || i===track.length-1) knots.push({t,q});
    if (!bin || t-bin.start >= 0.065) {
      finish();
      bin = {start:t, sum:[0,0,0], spin:[0,0,0], n:0, time:0};
    }
    const acceleration = m.body(sample.acceleration);
    if (norm(acceleration)>16) continue;
    const a = m.rotate(q, acceleration),spin=m.rotate(q,rate);
    for (let j=0;j<3;j++) {bin.sum[j] -= a[j];bin.spin[j]+=spin[j];}
    bin.n++;
    bin.time += t;
  }
  finish();
  if (!bins.length || !knots.length) return;
  // A symmetric window suppresses road vibration without introducing phase lag.
  // Down is estimated in an inertial frame, then rotated back at each video time.
  const turns=weightTurns(bins), radius=7;
  let first=0, end=0;
  for (const knot of knots) {
    while (first < bins.length && bins[first].t < knot.t-radius) first++;
    while (end < bins.length && bins[end].t <= knot.t+radius) end++;
    let direction;
    for (let pass=0;pass<2;pass++) {
      const sum = [0,0,0];
      let total = 0;
      for (let b=first; b<end; b++) {
        const item = bins[b];
        const temporal = 1-((item.t-knot.t)/radius)**2;
        const agreement = direction ? 1/(1+Math.max(0,1-dot(item.down,direction))*12) : 1;
        const w = item.weight*temporal*temporal*agreement;
        total += w;
        for (let j=0;j<3;j++) sum[j]+=w*item.down[j];
      }
      if (total < 0.01 || norm(sum)<0.48*total) break;
      direction = unit(sum);
    }
    if (direction) knot.down = m.rotate(m.inverse(knot.q),
      turns ? refineBend(bins,first,end,knot.t,direction) : direction);
  }
  const usable = knots.filter(k => k.down);
  if (!usable.length) return;
  return {
    start:usable[0].t, end:usable.at(-1).t,
    at(t) {
      const [a,b,f] = nearestPair(usable,t);
      return blend(a.down,b.down,f);
    },
    samples:track.length, bins:bins.length, turns
  };
}

export async function createPreviewMotion(reader, m, signal, initialTime=0, memo) {
  if (!reader || reader.count < 10) return;
  const firstCount = Math.min(reader.count,12288);
  signal.throwIfAborted();
  let head=memo?.head;
  if (!head || head.length!==reader.count) {
    const prefix = await reader.read(0,firstCount);
    signal.throwIfAborted();
    if (prefix.length<10) return;
    const base=prefix.sampleAt(0).captureTime;
    const origin = reader.timeOf(base);
    const end = reader.timeOf(prefix.sampleAt(prefix.length-1).captureTime);
    if (!(end>origin)) return;
    const window=gravityWindow(prefix,reader.timeOf,m);
    if(!window)return;
    head={base,origin,end,window,length:reader.count};
    if (memo) {memo.head=head;memo.windows=[];}
  } else reader.restoreBase?.(head.base);
  const origin=head.origin;
  let hz=clamp((firstCount-1)/(head.end-origin),20,4000);
  let current=head.window;
  const initialDown = current.at(0);
  const mounting = m.choose(initialDown);
  let previous, pending=false, latest=initialTime, refresh, failedAt, lastError, lastDown;
  let lastReadIndex=0, lastReadTime=origin, lastEnd=firstCount;
  const cover = (window,t) => window && t>=window.start-.02 && t<=window.end+.02;
  const diagnostics = () => ({
    samples:current.samples, bins:current.bins, turns:current.turns, from:current.start, to:current.end,
    down:lastDown,
    pending, covered:!!(cover(current,latest)||cover(previous,latest)), error:lastError
  });

  async function loadWindow(t) {
    const saved=memo?.windows?.find(({result,index,count})=>
      result!==current && cover(result,t) &&
      (t>result.start+4 || index===0) &&
      (t<result.end-7 || index+count>=reader.count));
    if(saved)return saved;
    // Seek by the measured sample rate, correct the estimate from the returned
    // timestamps if needed. A long clip need not have a perfect 1 kHz clock.
    const count = Math.min(reader.count,Math.max(256,Math.min(32768, Math.ceil(hz*25))));
    const lead = Math.min(8,count/hz*.34);
    let index = Math.round(lastReadIndex + (t-lastReadTime-lead)*hz);
    for (let attempt=0;attempt<3;attempt++) {
      index = clamp(index,0,reader.count-count);
      const track = await reader.read(index,count);
      signal.throwIfAborted();
      if (track.length<10) return;
      const start = reader.timeOf(track.sampleAt(0).captureTime);
      const end = reader.timeOf(track.sampleAt(track.length-1).captureTime);
      if (!(end>start)) return;
      if (index>firstCount && start>origin+1) {
        const measured=index/(start-origin);
        if (measured>hz*.75 && measured<hz*1.25) hz=measured;
      }
      if (t<start-.05 || t>end+.05) {
        const corrected = clamp(index+Math.round((t-start-lead)*hz),0,reader.count-count);
        if (corrected!==index) {index=corrected;continue;}
        if (t<start-.6 || t>end+.6) return;
      }
      const result=gravityWindow(track, reader.timeOf, m);
      if (!result) return;
      return {result,index,start,count};
    }
  }
  function shouldLoad(t) {
    if (signal.aborted || reader.count===firstCount || pending) return false;
    if (failedAt!==undefined && Math.abs(t-failedAt)<2) return false;
    if (cover(current,t)) return lastEnd<reader.count && t>current.end-Math.min(6.9,(current.end-current.start)*.57);
    if (cover(previous,t) && t<current.start) return t<previous.end-6.9;
    if (t<current.start && !lastReadIndex || t>current.end && lastEnd>=reader.count) return false;
    return true;
  }
  async function request(t) {
    pending=true;
    try {
      const loaded=await loadWindow(t);
      if (signal.aborted) return;
      if (!loaded) {failedAt=t;lastError='该时间段没有可靠姿态';return;}
      previous=current;
      current=loaded.result;
      lastReadIndex=loaded.index;
      lastReadTime=loaded.start;
      lastEnd=loaded.index+loaded.count;
      if(memo) memo.windows=[loaded,...memo.windows.filter(w=>w!==loaded)].slice(0,2);
      failedAt=lastError=undefined;
    } catch {
      failedAt=t;
      lastError='姿态分段读取失败';
    } finally {
      pending=false;
      if (!signal.aborted) {
        if (Math.abs(latest-t)>2 && !cover(current,latest) && shouldLoad(latest)) void request(latest);
        refresh?.(time=>cover(current,time));
      }
    }
  }
  function prepare(t) {
    if (!Number.isFinite(t) || signal.aborted) return;
    latest=t;
    if (shouldLoad(t)) void request(t);
  }
  function at(t) {
    prepare(t);
    let gravity=lastDown ?? initialDown;
    if (cover(previous,t) && cover(current,t) && current.start>=previous.start) {
      const overlap=Math.max(.05,previous.end-current.start);
      const fraction=smooth((t-current.start)/overlap,.40,.63);
      gravity=blend(previous.at(t),current.at(t),fraction);
    } else if (cover(current,t)) gravity=current.at(t);
    else if (cover(previous,t)) gravity=previous.at(t);
    else if (Math.abs(current.end-t)<1 || Math.abs(current.start-t)<1) gravity=current.at(t);
    lastDown=gravity;
    return m.level(mounting, gravity);
  }
  if (initialTime>0 && shouldLoad(initialTime)) await request(initialTime);
  signal.throwIfAborted();
  return {...mounting, at, prepare, diagnostics, onUpdate(fn){refresh=fn;}};
}
