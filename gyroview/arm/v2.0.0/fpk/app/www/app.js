import { estimateHorizon, aggregateHorizons } from './horizon-auto.js';
const player = document.getElementById('player');
const message = document.getElementById('message');
const resolution = document.getElementById('resolution');
const entries = document.getElementById('entries');
const securityNotice = document.getElementById('securityNotice');
const horizonRoll = document.getElementById('horizonRoll');
const lrvNotice = document.getElementById('lrvNotice');
const openOriginalButton = document.getElementById('openOriginal');
const lrvHint = document.getElementById('lrvHint');
const previewControls = document.getElementById('previewControls');
const previewMode = document.getElementById('previewMode');
const motionDisclosure = document.getElementById('motionDisclosure');
const motionPanel = document.getElementById('motionPanel');
const modeLabel = document.getElementById('modeLabel');
const togglePreviewMotion = document.getElementById('togglePreviewMotion');
const silentPlayback = document.getElementById('silentPlayback');
const openPreviewButton = document.getElementById('openPreview');
const playbackNotice = document.getElementById('playbackNotice');
const audioNotice = document.getElementById('audioNotice');
const audioTools = document.getElementById('audioTools');
const playbackDiagnostic = document.getElementById('playbackDiagnostic');
let originalPath = null;
let previewPath = null;
let audioState = '';
let firstFrameShown = false;
let pendingPreviewChange;
let sourceSwitch = null;
let refreshQuality = () => {};
const firstPaint = document.getElementById('firstPaint');
let openStarted, paintStarted;
function isLrv(name) {
  const filename = (name || '').split(/[\\/]/).pop();
  return /\.lrv$/i.test(filename) ||
    /^LRV_\d{8}_\d{6}_(?:01|11)_\d+(?:-[^.]+)?\.insv$/i.test(filename);
}
function expandMotion(expanded) {
  motionDisclosure.setAttribute('aria-expanded', String(expanded));
  motionPanel.hidden = !expanded;
}
motionDisclosure.addEventListener('click', () => expandMotion(motionPanel.hidden));
document.querySelector('.motion-bar').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !motionPanel.hidden) {
    expandMotion(false);
    motionDisclosure.focus();
  }
});
// The saved default belongs to future recordings. A source switch is the same recording.
const defaultFullMotion = document.getElementById('defaultFullMotion');
const motionHint = document.getElementById('motionHint');
const motionKey = 'gyroview-arm.defaultFullMotion';
function describeMotionDefault(persistent) {
  const note = defaultFullMotion.checked ? '下次打开时生效，加载稍慢' : '下次打开时使用快速预览';
  motionHint.textContent = (persistent ? '' : '仅本页有效 · ') + note;
}
function readMotionDefault() {
  try {
    defaultFullMotion.checked = localStorage.getItem(motionKey) === '1';
    describeMotionDefault(true);
  } catch { describeMotionDefault(false); }
}
readMotionDefault();
defaultFullMotion.addEventListener('change', () => {
  try {
    localStorage.setItem(motionKey, defaultFullMotion.checked ? '1' : '0');
    describeMotionDefault(true);
  } catch { describeMotionDefault(false); }
});
window.addEventListener('storage', event => {
  if (event.key === motionKey || event.key === null) readMotionDefault();
});
function setQuickPreview(enabled) {
  player.toggleAttribute('data-quick-preview', enabled);
  modeLabel.textContent = enabled ? '快速预览' : '完整防抖';
  togglePreviewMotion.title = enabled ? '需读取整段姿态数据，长视频会多等几秒' : '按当前播放位置读取姿态';
  previewMode.textContent = enabled ? '快速预览 · 正在识别方向' : '完整防抖 · 加载整段姿态数据';
  togglePreviewMotion.textContent = enabled ? '加载完整防抖' : '切回快速预览';
}
function beginPreview(resume = null) {
  pendingPreviewChange = undefined;
  if (!resume) expandMotion(false);
  previewControls.hidden = true;
  previewPath = null;
  openPreviewButton.hidden = true;
  setQuickPreview(resume?.quick ?? !defaultFullMotion.checked);
  if (!resume && player.stabilization !== 'horizon') player.setStabilization('horizon');
}
function updateLrvNotice(name, original = null, serverPreview = false, fromNas = false) {
  const isPreview = serverPreview || isLrv(name);
  lrvNotice.hidden = !isPreview;
  originalPath = isPreview ? original : null;
  openOriginalButton.hidden = !originalPath;
  lrvHint.hidden = Boolean(originalPath);
  lrvHint.textContent = fromNas
    ? '同目录未找到匹配的 INSV 原片，请将原片放在同一目录并保留相机文件名。'
    : '如需查看原画质，请打开对应的 INSV 原片。';
}
let transition;
function removeTransition(){
  if (!transition) return;
  clearTimeout(transition.timer);
  transition.layer.remove();
  transition=undefined;
}
function showTransition(path) {
  removeTransition();
  const canvas=player.shadowRoot?.querySelector('canvas[part="canvas"]');
  if (!canvas || !firstFrameShown || !canvas.width || !canvas.height) return;
  const layer=document.createElement('div');
  layer.className='switch-preview';
  layer.setAttribute('role','status');
  const frame=document.createElement('canvas');
  const scale=Math.min(1,1280/Math.max(canvas.width,canvas.height));
  frame.width=Math.round(canvas.width*scale);
  frame.height=Math.round(canvas.height*scale);
  frame.setAttribute('aria-hidden','true');
  try {
    frame.getContext('2d').drawImage(canvas,0,0,frame.width,frame.height);
  } catch { return; }
  const label=document.createElement('span');
  label.textContent='正在切换到'+(path===previewPath?' LRV 预览':' INSV 原片')+'，暂留上一帧';
  layer.append(frame,label);
  canvas.parentElement.append(layer);
  // Never obscure errors or the controls if the new decoder cannot start.
  transition={layer,timer:setTimeout(removeTransition,12000)};
}
async function switchQualitySource(path) {
  if (!path || path === currentPath || sourceSwitch) return;
  const oldPath=currentPath;
  const state = player.metadata ? {
    view: {...player.view}, mode: player.viewMode, playing: !player.paused,
    position: player.currentTime, quick: player.hasAttribute('data-quick-preview')
  } : {position:0,playing:true,quick:true};
  if (player.metadata && !player.paused) player.pause();
  showTransition(path);
  const hold=player.holdPreview;
  hold?.(true);
  let held=Boolean(hold);
  function release() {
    if (held && player.holdPreview===hold) hold(false);
    held=false;
  }
  sourceSwitch = state;
  refreshQuality();
  try { await openFromFileManager(path,state); }
  catch (error) {
    if(sourceSwitch!==state) return;
    removeTransition();
    release();
    if (!state.view || !oldPath) { showError(error); return; }
    // A failed lookup leaves the original player intact. A decode failure
    // has already replaced it. Reopen its previous source just once.
    if (oldPath===currentPath && player.metadata) {
      firstPaint.hidden=!firstFrameShown;
      if(state.playing) player.play().catch(()=>{});
    } else {
      try { await openFromFileManager(oldPath,state); }
      catch (fallbackError) {
        if(sourceSwitch===state) message.textContent='切换和返回原素材均失败，请重新打开素材。';
        return;
      }
    }
    if(sourceSwitch===state) message.textContent='清晰度切换失败，已返回原素材。';
  }
  finally {
    release();
    if (sourceSwitch === state) sourceSwitch = null;
    refreshQuality();
  }
}
openOriginalButton.addEventListener('click', () => switchQualitySource(originalPath));
openPreviewButton.addEventListener('click', () => switchQualitySource(previewPath));
silentPlayback.addEventListener('click', () => {
  player.dispatchEvent(new Event('requestsilentplayback'));
  if (player.paused) player.play().catch(showError);
});
const pacing=document.getElementById('cadence');
let runStats;
function printPacing(now) {
  const s=runStats;
  if (!s || now-s.start<500) return;
  s.last=now;
  pacing.hidden=false;
  pacing.value='本次播放 '+((now-s.start)/1000).toFixed(1)+' 秒，已显示 '+s.frames+
    ' 帧，中途缓冲 '+s.waits+' 次，最长画面间隔 '+Math.round(s.gap)+' 毫秒。';
}
player.addEventListener('statuschange', ({detail})=>{
  if(detail==='playing' && !runStats) {
    const now=performance.now();
    runStats={start:now,prev:now,last:now,frames:0,gap:0,waits:0};
    pacing.hidden=true;
  } else if(detail==='buffering' && runStats) {
    runStats.waits++;
    printPacing(performance.now());
  } else if(detail!=='playing') {
    printPacing(performance.now());
    runStats=null;
    if(detail!=='ended' && detail!=='paused')pacing.hidden=true;
  }
});
function updatePlaybackDiagnostic() {
  const labels = {
    playing: '播放中', buffering: '等待后续画面或音频', paused: '已暂停',
    seeking: '正在跳转', ready: '已准备', ended: '已结束', error: '播放错误'
  };
  playbackDiagnostic.hidden = !audioState && !firstFrameShown;
  playbackDiagnostic.value = '播放：' + (labels[player.status] || player.status) +
    '。首帧：' + (firstFrameShown ? '已显示' : '等待') + '。' + audioState;
}
// Keep the same recovery action in Diagnostics. Surface it only during a
// delayed start, before the player's six-second silent-clock fallback.
let audioWaitTimer;
function showAudioNotice(text = '', offerRecovery = false) {
  clearTimeout(audioWaitTimer);
  playbackNotice.textContent = text;
  audioNotice.hidden = !text;
  const host = offerRecovery ? audioNotice : audioTools;
  if (silentPlayback.parentNode !== host) host.append(silentPlayback);
}
player.addEventListener('audioclock', ({ detail }) => {
  const messages = {
    available: '使用原片音轨。',
    starting: '正在等待音频启动。',
    playing: '音频已启动。',
    timeout: '音频启动超时，已切换为无声播放。',
    manual: '已切换为无声播放。',
    unavailable: '当前使用无声时钟。'
  };
  audioState = messages[detail] || '';
  audioTools.hidden = !['available', 'starting', 'playing'].includes(detail);
  showAudioNotice(['timeout', 'manual'].includes(detail) ? audioState : '');
  if (detail === 'starting') {
    // While a play() promise is pending, the media clock may still look
    // paused. An explicit pause/seek cancels it via the audio clock instead.
    audioWaitTimer = setTimeout(() => {
      showAudioNotice('音频启动较慢，可先无声播放。', true);
    }, 1500);
  }
  updatePlaybackDiagnostic();
});
player.addEventListener('frame', event => {
  if(runStats){
    const now=performance.now();
    runStats.frames++;
    runStats.gap=Math.max(runStats.gap,now-runStats.prev);
    runStats.prev=now;
    if(now-runStats.last>=1000)printPacing(now);
  }
  if (firstFrameShown) return;
  removeTransition();
  firstFrameShown = true;
  if (paintStarted != null) {
    firstPaint.hidden = false;
    firstPaint.value = '打开至首帧 ' + elapsedText(paintStarted) + '，首帧位置 ' + Number(event.detail).toFixed(2) + ' 秒。';
    paintStarted = null;
  }
  updatePlaybackDiagnostic();
});
player.addEventListener('statuschange', ({ detail }) => {
  if (detail === 'loading' || detail === 'idle') {
    if (detail === 'loading') {
      paintStarted = openStarted ?? performance.now();
      openStarted = null;
      firstPaint.hidden = true;
      document.getElementById('imuDiagnosticResult').textContent = '';
    }
    audioState = '';
    firstFrameShown = false;
    audioTools.hidden = true;
    showAudioNotice();
    if (detail === 'idle') modeLabel.textContent = '防抖设置';
  } else if (['ended', 'seeking', 'error'].includes(detail)) {
    clearTimeout(audioWaitTimer);
    if (silentPlayback.parentNode === audioNotice || detail === 'error') showAudioNotice();
    if (detail === 'error') audioTools.hidden = true;
  }
  updatePlaybackDiagnostic();
});
togglePreviewMotion.addEventListener('click', async () => {
  const generation = openGeneration;
  const state = pendingPreviewChange ?? {
    position: player.currentTime,
    wasPaused: player.paused,
    autoplay: player.autoplay
  };
  const change = { ...state };
  pendingPreviewChange = change;
  setQuickPreview(!player.hasAttribute('data-quick-preview'));
  if (!player.hasAttribute('data-quick-preview')) player.setStabilization('horizon');
  startPlayerTiming();
  player.autoplay = !state.wasPaused;
  message.textContent = '正在切换预览模式…';
  try {
    const loading = player.load();
    await loading;
    if (generation === openGeneration && pendingPreviewChange === change) {
      player.currentTime = state.position;
    }
  } catch (error) {
    if (generation === openGeneration && pendingPreviewChange === change) showError(error);
  } finally {
    if (generation === openGeneration && pendingPreviewChange === change) {
      player.autoplay = state.autoplay;
      pendingPreviewChange = undefined;
    }
  }
});
let currentPath = null;
let openGeneration = 0;
let locating;
const diagnoseButton = document.getElementById('diagnose');
const diagnostic = document.getElementById('diagnostic');
const openTiming = document.getElementById('openTiming');
const mergeIndex = document.getElementById('mergeIndex');
const compareIndex = document.getElementById('compareIndex');
const indexLog = document.getElementById('indexLog');
let indexSession;
let verifiedRevisions = new Map();
let activeRevisions = new Map();
// Only valid for the next load, after /api/open checked this pair and its
// permissions. The index stage consumes and resets verifiedRevisions.
player.previewIdentity=(main,second)=>{
  const parts=[main,second].filter(Boolean);
  if (!mergeIndex.checked || !main || parts.length!==verifiedRevisions.size) return;
  if (parts.every(url=>verifiedRevisions.get(url))) return parts.map(url=>verifiedRevisions.get(url)).join('/');
};
const tabIndexes = new Map();
const maxIndexBytes = 40 * 1024 * 1024;
function rememberBundle(url,bundle) {
  tabIndexes.delete(url);
  if (!bundle.revision || bundle.length > maxIndexBytes) return;
  tabIndexes.set(url,bundle);
  let used = 0;
  for (const entry of tabIndexes.values()) used += entry.length;
  while (used > maxIndexBytes || tabIndexes.size>3) {
    const oldest=tabIndexes.keys().next().value;
    used -= tabIndexes.get(oldest).length;
    tabIndexes.delete(oldest);
  }
}
compareIndex.onclick = async () => {
  if (!currentPath) return;
  try { await player.load(); } catch (error) { showError(error); }
};

// Retain compressed bytes across transport interruptions. Total transfer time
// isn't a stall; only an interval with no progress should cause a retry.
async function readPackedIndex(endpoint, signal, report, count) {
  const packed=typeof DecompressionStream==='function';
  if (packed) endpoint.searchParams.set('packed','1');
  let buffer, first, received=0, revision, lastProgress=0;
  for (let attempt=0;attempt<3;attempt++) {
    signal?.throwIfAborted();
    const ctrl=new AbortController();
    const cancel=()=>ctrl.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    let timer=setTimeout(cancel,4500+attempt*1200);
    let retry=true;
    try {
      const headers={};
      if (received) {
        endpoint.searchParams.set('revision',revision);
        headers.Range='bytes='+received+'-';
      }
      count();
      const response=await fetch(endpoint,{headers,signal:ctrl.signal,cache:'no-store',credentials:'same-origin'});
      if (!response.ok) {
        retry=response.status>=500;
        throw Error('HTTP '+response.status);
      }
      if (!packed || !received && response.headers.get('X-Index-Format')!=='gzip-stream') {
        clearTimeout(timer);
        timer=setTimeout(cancel,30000);
        return {response,data:new Uint8Array(await response.arrayBuffer()),wire:Number(response.headers.get('content-length'))};
      }
      const key=response.headers.get('X-Index-Revision'), size=Number(response.headers.get('content-length'));
      if (!received) {
        if (!key || !Number.isSafeInteger(size) || size<10 || size>49*1024*1024) {
          retry=false;
          throw Error('索引长度异常');
        }
        buffer=new Uint8Array(size); first=response; revision=key;
      } else if (response.status!==206 || revision!==key || size!==buffer.length-received ||
        response.headers.get('Content-Range')!=='bytes '+received+'-'+(buffer.length-1)+'/'+buffer.length) {
        retry=false;
        throw Error('索引续传校验失败');
      }
      const reader=response.body.getReader();
      for (;;) {
        clearTimeout(timer);
        timer=setTimeout(cancel,3200+attempt*1200);
        const {done,value}=await reader.read();
        if (done) break;
        buffer.set(value,received);
        received+=value.length;
        if (performance.now()-lastProgress>350) {
          lastProgress=performance.now();
          report('正在读取索引 '+Math.floor(received/buffer.length*100)+'%');
        }
      }
      if (received!==buffer.length) throw Error('索引传输中断');
      clearTimeout(timer);
      retry=false;
      const decompressed=new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
      const data=new Uint8Array(await new Response(decompressed).arrayBuffer());
      signal?.throwIfAborted();
      return {data,response:first,wire:received};
    } catch (error) {
      if (signal?.aborted || !retry || attempt>=2 || !packed) throw error;
      if (buffer && received===buffer.length) received=0;
      report('索引读取中断，从 '+received+' 字节继续');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      ctrl.abort();
    }
  }
}

// Undo the transport encoding before handing the MP4 sample tables to either
// parser. Accumulate in two 32-bit words so co64 offsets never lose bits.
function restoreTables(ranges,columns) {
  if (!Array.isArray(columns) || columns.length>128) throw Error('索引列数异常');
  const block=new Uint8Array(32768*12);
  for (const [start,end,width,delta] of columns) {
    const part=ranges.find(p=>p.offset<=start && end<=p.offset+p.bytes.length);
    if (!part || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        end<=start || ![4,8,12].includes(width) || (end-start)%width ||
        (delta && width===12)) throw Error('索引表越界');
    const bytes=part.bytes.subarray(start-part.offset,end-part.offset);
    for (let i=0;i<bytes.length;i+=width*32768) {
      const n=Math.min(bytes.length-i,width*32768);
      const rows=n/width;
      for (let j=0;j<width;j++) {
        let src=i+j*rows;
        for (let dest=j;dest<n;dest+=width) block[dest]=bytes[src++];
      }
      if (delta) {
        const view=new DataView(block.buffer,0,n);
        let lo=0,hi=0;
        for (let p=0;p<n;p+=width) {
          const x=lo+view.getUint32(p+width-4);
          lo=x>>>0;
          view.setUint32(p+width-4,lo);
          if (width===8) {
            hi=(hi+view.getUint32(p)+(x>=4294967296?1:0))>>>0;
            view.setUint32(p,hi);
          }
        }
      }
      bytes.set(block.subarray(0,n),i);
    }
  }
}

// An index contains the timing and keyframe map of the whole movie. The
// first location page is inline. Subsequent pages are verified independently
// against the same file and retained only in this viewer tab.
function attachPages(table, bundle, signal, url) {
  if (!bundle.pages) return;
  const [total,descriptors] = bundle.pages;
  if (!Number.isInteger(total) || total<2 || total>8192 || !descriptors.length ||
      descriptors.length>8 || !bundle.revision) throw Error('分页索引无效');
  const specs=descriptors.map(([id,count,width])=>{
    const track=table.trackWithId(id);
    if (!track || count!==track.sampleCount || ![4,8].includes(width) ||
        Math.ceil(count/total)>1536) throw Error('分页与音视频轨道不一致');
    return {track,count,width};
  });
  const cache=bundle.pageCache??=new Map();
  const loaded=new Set([0]), pending=new Map();
  const endpoint=new URL(url);
  endpoint.pathname=endpoint.pathname.replace(/\/file$/, '/table');
  endpoint.searchParams.set('revision',bundle.revision);
  function install(page, bytes) {
    let pos=0;
    for (const {track,count,width} of specs) {
      const left=Math.floor(count*page/total),right=Math.floor(count*(page+1)/total);
      const n=right-left, base=pos+n*4;
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
      for (let i=0;i<n;i++) {
        const size=view.getUint32(pos+i*4);
        const address=base+i*width;
        const offset=width===4 ? view.getUint32(address) :
          view.getUint32(address)*4294967296+view.getUint32(address+4);
        if (!Number.isSafeInteger(offset) || offset+size>bundle.size) throw Error('音视频偏移越界');
        track.parts.sizes[left+i]=size;
        track.parts.offsets[left+i]=offset;
      }
      pos=base+n*width;
    }
    if (pos!==bytes.length) throw Error('分页长度异常');
    loaded.add(page);
  }
  async function request(page) {
    const requestUrl=new URL(endpoint);
    requestUrl.searchParams.set('page',page);
    let expected=0;
    const columns=[];
    for (const {count,width} of specs) {
      const rows=Math.floor(count*(page+1)/total)-Math.floor(count*page/total);
      if (!rows) continue;
      columns.push([expected,expected+4*rows,4,false]);
      expected+=4*rows;
      columns.push([expected,expected+width*rows,width,true]);
      expected+=width*rows;
    }
    for (let i=0;i<3;i++) {
      signal?.throwIfAborted();
      const ctrl=new AbortController();
      const abort=()=>ctrl.abort();
      signal?.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(abort,3500+i*2200);
      let retry=true;
      try {
        const res=await fetch(requestUrl,{signal:ctrl.signal,cache:'no-store',credentials:'same-origin'});
        if (!res.ok) {
          retry=res.status>=500 || res.status===429;
          throw Error(res.status===409?'素材已更新，请重新打开':'索引分段 HTTP '+res.status);
        }
        if (res.headers.get('X-Index-Revision')!==bundle.revision) {
          retry=false;
          throw Error('素材已更新，请重新打开');
        }
        const bytes=new Uint8Array(await res.arrayBuffer());
        if (bytes.length!==expected) throw Error('索引分段数据不完整');
        restoreTables([{offset:0,bytes}],columns);
        signal?.throwIfAborted();
        install(page,bytes);
        cache.set(page,bytes);
        while(cache.size>12) cache.delete(cache.keys().next().value);
        return;
      } catch(error) {
        signal?.throwIfAborted();
        if (!retry || i===2) throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        ctrl.abort();
      }
    }
  }
  function ensure(page) {
    if(loaded.has(page)) return;
    const saved=cache.get(page);
    if(saved) { install(page,saved);return; }
    if (!pending.has(page)) {
      const promise=request(page).finally(()=>pending.delete(page));
      pending.set(page,promise);
    }
    return pending.get(page);
  }
  for (const {track,count} of specs) {
    track.previewPage=sample=>ensure(Math.floor(((sample+1)*total-1)/count));
  }
}

function expandParts(data,cursor,parts,sparse,size) {
  let total=0, hole=0;
  const ranges=parts.map(([offset,length])=>{
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length<=0 ||
        offset<0 || offset+length>size || (total+=length)>48*1024*1024)
      throw Error('索引范围异常');
    const bytes=new Uint8Array(length);
    let pos=offset;
    const take=until=>{
      const len=until-pos;
      if (!Number.isSafeInteger(len) || len<0 || cursor+len>data.length) throw Error('索引不完整');
      bytes.set(data.subarray(cursor,cursor+len),pos-offset);
      cursor+=len;
      pos=until;
    };
    while(hole<sparse.length && sparse[hole][0]<offset+length && sparse[hole][1]<=offset+length) {
      const [begin,end]=sparse[hole++];
      if(!Number.isSafeInteger(end) || end<=begin)throw Error('索引空段异常');
      take(begin);
      pos=end;
    }
    take(offset+length);
    return {offset,bytes};
  });
  if (cursor!==data.length || hole!==sparse.length) throw Error('索引范围不匹配');
  return {ranges,total};
}

async function fetchBundle(url, signal, report, count) {
  const endpoint = new URL(url);
  endpoint.pathname = endpoint.pathname.replace(/\/file$/, '/index');
  endpoint.searchParams.set('tables',player.supportsPreviewPages?'2':'1');
  const revision=activeRevisions.get(url);
  if (revision)endpoint.searchParams.set('revision',revision);
  const start = performance.now();
  try {
    const {data,response,wire}=await readPackedIndex(endpoint,signal,report,count);
    const split = data.indexOf(10);
    if (split < 0 || split > 16384) throw Error('索引格式异常');
    const [size,parts,skipped=0,columns=[],stats=[],sparse=[],pages]=JSON.parse(new TextDecoder().decode(data.subarray(0,split)));
    if (!Number.isSafeInteger(size) || size <= 0 || !parts.length) throw Error('文件大小异常');
    const {ranges,total}=expandParts(data,split+1,parts,sparse,size);
    if(columns.length) restoreTables(ranges,columns);
    const state = response.headers.get('X-Index-Cache');
    report('合并读取 ' + elapsedText(start) + '，飞牛处理 ' + (response.headers.get('X-Index-Ms') ?? '?') +
      ' ms，' + (state === 'hit' ? '缓存命中' : state === 'miss' ? '新建缓存' : '缓存状态未知') +
      '，首包 '+Math.ceil(wire/1024)+' KiB，省去或延后 '+Math.floor(skipped/1024)+' KiB'+
      (pages?'，按需读取（共 '+pages[0]+' 页）':''));
    const bundle={size,ranges,pages,revision:response.headers.get('X-Index-Revision'),length:total};
    if (pages && !bundle.revision) throw Error('缺少素材版本');
    rememberBundle(url,bundle);
    return bundle;
  } catch (error) {
    if (signal?.aborted) throw error;
    report('合并读取失败，已回退分段读取（' + (error.name==='AbortError' ? '超时' : error.message) + '）');
    return null;
  }
}

function createIndexSession(enabled, report, revisions) {
  const bundles = new Map();
  let requests = 0, served = 0;
  return {
    summary: () => '索引网络请求 ' + requests + ' 次，本地响应 ' + served + ' 次',
    async read(url, init) {
      init.signal?.throwIfAborted();
      if (enabled && !bundles.has(url)) {
        const saved=tabIndexes.get(url);
        if (saved && saved.revision && revisions.get(url)===saved.revision) {
          report('已核对素材版本，复用此页面的索引');
          rememberBundle(url,saved);
          bundles.set(url,saved);
        } else {
          bundles.set(url, fetchBundle(url, init.signal, report,()=>requests++));
        }
      }
      const bundle = await bundles.get(url);
      init.signal?.throwIfAborted();
      const range = new Headers(init.headers).get('Range');
      if (bundle) {
        const {size, ranges} = bundle;
        if (init.method === 'HEAD') {
          served++;
          return new Response(null, {headers:{'Content-Length':String(size),'Accept-Ranges':'bytes'}});
        }
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (match) {
          const a = Number(match[1]), b = Number(match[2]);
          const part = ranges.find(p => a >= p.offset && b < p.offset + p.bytes.length);
          if (part && b >= a) {
            served++;
            const response=new Response(part.bytes.subarray(a-part.offset,b-part.offset+1), {status:206, headers:{
              'Content-Length':String(b-a+1), 'Content-Range':'bytes '+a+'-'+b+'/'+size,
              'Accept-Ranges':'bytes', 'Content-Type':'application/octet-stream'
            }});
            if(bundle.pages) response.attachPreviewPages=table=>attachPages(table,bundle,init.signal,url);
            return response;
          }
        }
      }
      requests++;
      const start = performance.now();
      try {
        const response = await mediaFetch(url,init);
        report((range || init.method) + ' · HTTP ' + response.status + ' · 等待响应头 ' + elapsedText(start));
        return response;
      } catch (error) {
        report((range || init.method) + ' · 请求失败 ' + elapsedText(start));
        throw error;
      }
    }
  };
}
function mediaFetch(url,init) {
  const revision=activeRevisions.get(url);
  if (!revision) return fetch(url,init);
  const versioned=new URL(url);
  versioned.searchParams.set('revision',revision);
  return fetch(versioned,init);
}
function indexFetch(url, init) {
  const parsed = new URL(url, location.href);
  if (parsed.origin!==location.origin || parsed.pathname!==new URL('api/file',location.href).pathname) return fetch(url,init);
  return indexSession ? indexSession.read(url,init) : mediaFetch(url,init);
}
player.addEventListener('preparationstage', ({detail}) => {
  if (detail.label !== '容器与索引') return;
  if (detail.milliseconds === null && currentPath) {
    startPlayerTiming(playerLoadStarted === null ? '' : lookupTiming);
    const lines = [mergeIndex.checked ? '索引加速已启用' : '原始分段读取'];
    indexLog.value = lines[0];
    const session = createIndexSession(mergeIndex.checked, line => {
      if (indexSession === session && lines.length < 30) {
        if (lines.at(-1).startsWith('正在读取索引')) lines.pop();
        lines.push(line);
        indexLog.value = lines.join('\n');
      }
    },verifiedRevisions);
    verifiedRevisions = new Map();
    indexSession = session;
  } else if (indexSession) {
    indexLog.value += '\n' + indexSession.summary();
    indexSession = null;
  }
});
let playerLoadStarted = null;
let playerStages = [];
let lookupTiming = '';
let pendingStage = '';
function elapsedText(start) { return ((performance.now() - start) / 1000).toFixed(2) + ' 秒'; }
function startPlayerTiming(lookup = '') {
  lookupTiming = lookup;
  playerStages = [];
  pendingStage = '';
  playerLoadStarted = performance.now();
  openTiming.hidden = false;
  openTiming.value = lookupTiming + '正在准备播放…';
}
player.addEventListener('preparationstage', ({ detail }) => {
  if (playerLoadStarted === null) return;
  if (detail.milliseconds !== null) {
    playerStages.push(detail.label + ' ' + (detail.milliseconds / 1000).toFixed(2) + ' 秒');
  }
  pendingStage = detail.milliseconds === null ? detail.label : '';
  const finished = playerStages.length ? playerStages.join('，') + '。' : '';
  const status = detail.milliseconds === null ? '正在处理：' + detail.label + '…' : '正在准备播放…';
  openTiming.value = lookupTiming + finished + status;
});
async function waitForPlayer() {
  if (customElements.get('gyro-view')) return;
  let timeout;
  try {
    await Promise.race([
      customElements.whenDefined('gyro-view'),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('播放器未能初始化，请刷新应用页面后重试。')), 10000);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
function mediaUrl(file) { return new URL('api/file?path=' + encodeURIComponent(file), location.href).href; }
async function diagnoseConnection() {
  if (!currentPath) return;
  diagnostic.hidden = false;
  diagnostic.textContent = '正在检查素材读取连接……';
  try {
    const response = await fetch(mediaUrl(currentPath), {method:'GET', headers:{Range:'bytes=0-0'}, credentials:'same-origin', cache:'no-store'});
    const contentRange = response.headers.get('Content-Range');
    if (response.status === 206 && /^bytes 0-0\/\d+$/.test(contentRange || '')) {
      const data = await response.arrayBuffer();
      diagnostic.textContent = data.byteLength === 1 ? '素材分段读取检查通过（HTTP 206）。如仍无法播放，请提供手机型号、系统版本及错误提示。' : '素材分段响应长度异常。';
    } else {
      response.body?.cancel();
      diagnostic.textContent = '素材读取检查未通过：HTTP ' + response.status + '，' + (contentRange ? '分段响应格式异常' : '未收到分段信息') + '。请检查飞牛登录状态、素材授权及连接。';
    }
  } catch {
    diagnostic.textContent = '无法连接素材服务。请检查飞牛登录状态、网络与 HTTPS 连接，再试一次。';
  }
}
diagnoseButton.addEventListener('click', diagnoseConnection);
let previousPath = null;
let nextPath = null;
function navigationButton(label, path) {
  const button = document.createElement('button');
  button.type = 'button'; button.disabled = true; button.className = 'icon-button source-nav-button';
  button.setAttribute('aria-label', label); button.title = label;
  button.innerHTML = '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + path + '"></path></svg>';
  return button;
}
const previousButton = navigationButton('上一个素材', 'M6 5h2v14H6V5zm3 7 9-7v14l-9-7z');
const nextButton = navigationButton('下一个素材', 'M16 5h2v14h-2V5zm-1 7L6 5v14l9-7z');
customElements.whenDefined('gyro-view').then(() => {
  const shadow = player.shadowRoot;
  if (!shadow) return;
  const row = shadow.querySelector('.controls .row');
  const play = row?.querySelector('.play');
  if (!row || !play) return;
  const style = document.createElement('style');
  style.textContent = '.source-nav-button:disabled{opacity:.35;cursor:default}.source-nav-button:not(:disabled):hover{color:var(--gyro-view-accent)}';
  shadow.append(style);
  row.insertBefore(previousButton, play);
  play.insertAdjacentElement('afterend', nextButton);
});
const viewer = document.getElementById('viewer');
customElements.whenDefined('gyro-view').then(() => {
  const shadow = player.shadowRoot;
  let canvas = shadow?.querySelector('canvas');
  const spacer = shadow?.querySelector('.controls .row .spacer');
  if (!canvas || !spacer) return;
  const template = document.getElementById('renderControls').content.cloneNode(true);
  const control = template.querySelector('.render-control');
  const trigger = control.querySelector('.render-trigger');
  const panel = control.querySelector('.render-popup');
  const badge = control.querySelector('.render-badge');
  const current = control.querySelector('.render-current');
  // Keep previous saved preferences compatible. Display actual framebuffer sizes only.
  const grid = control.querySelector('.pixel-grid');
  const options = ['0.5','0.75','1','720','1080','1440','2160','4320'].map(value => {
    const b=document.createElement('button');
    b.type='button';
    b.className='render-option';
    b.dataset[Number(value)>1?'height':'scale']=value;
    grid.append(b);
    return b;
  });
  const sources = [...control.querySelectorAll('[data-source]')];
  const sourceLabel = control.querySelector('.render-source');
  let preferred='1';
  try { preferred=localStorage.getItem('gyroview-arm.render') || '1'; } catch {}
  if (!options.some(b => (b.dataset.scale || b.dataset.height)===preferred)) preferred='1';
  let gpuLimit=4096;
  function dimensions(height) {
    const width=Number(canvas.dataset.baseWidth)||canvas.width;
    const base=Number(canvas.dataset.baseHeight)||canvas.height;
    const scale=height>1 ? height/base : height;
    return [Math.max(1,Math.round(width*scale)), Math.max(1,Math.round(base*scale))];
  }
  function displayLimit() {
    const {tracks=[],layout}=player.metadata || {};
    const first = tracks[0];
    if (!first) return 0;
    const dual=layout==='multi-track'||layout==='split-files';
    return Math.min(gpuLimit, Math.max(first.codedWidth*(dual?2:1),first.codedHeight));
  }
  function available(height) {
    const [w,h] = dimensions(height);
    const track=player.metadata?.tracks?.[0];
    return !!track && w>0 && h<=track.codedHeight && Math.max(w,h)<=displayLimit() && w*h<=33177600;
  }
  function applyPreference() {
    const target=Number(preferred);
    const useFixed=target>1 && available(target);
    canvas.dataset.maxRenderSide=String(displayLimit());
    canvas.dataset.renderScale=target<=1 ? preferred : '1';
    canvas.dataset.renderHeight=useFixed ? preferred : '0';
    canvas.dispatchEvent(new Event('gyroview-render-scale-change'));
  }
  refreshQuality = () => {
    const isProxy=!lrvNotice.hidden;
    sourceLabel.textContent=isProxy?'LRV':'INSV';
    for (const option of sources) {
      const preview=option.dataset.source==='lrv';
      const selected=preview===isProxy;
      const paired=preview ? previewPath : originalPath;
      option.setAttribute('aria-pressed',String(selected));
      option.disabled=!!sourceSwitch || (!selected && !paired);
      option.title=selected ? '当前片源' : paired ? '切换片源，保留进度和视角' : '未找到同段文件';
    }
    openPreviewButton.disabled = openOriginalButton.disabled = !!sourceSwitch;
    togglePreviewMotion.disabled = !!sourceSwitch;
    updateRenderSize();
  };

  function updateRenderSize() {
    if (control.hidden) return;
    const { width, height } = canvas;
    const actual=width+'×'+height;
    badge.textContent=actual;
    current.textContent=actual;
    trigger.title='预览清晰度 · '+sourceLabel.textContent+' · '+actual;
    trigger.setAttribute('aria-label', '预览清晰度 '+sourceLabel.textContent+' · '+actual);
    // Collapse equivalent choices, including a preset that matches the current viewport.
    const unique=new Map();
    for (const b of options) {
      const value=Number(b.dataset.height||b.dataset.scale);
      const [w,h]=dimensions(value);
      const label=w+'×'+h;
      b.textContent=label;
      b.disabled=value>1 && !available(value);
      b.title=b.disabled?'超过片源或当前设备可用尺寸':label;
      b.setAttribute('aria-pressed',String(label===actual && !b.disabled));
      const other=unique.get(label);
      b.hidden=!!other;
      if (!other) unique.set(label,b);
    }
    const sorted=[...unique.values()].sort((a,b)=>parseInt(a.textContent)-parseInt(b.textContent));
    // Reorder only on an actual size-order change so keyboard focus stays intact.
    sorted.forEach((b,i)=>{if(grid.children[i]!==b) grid.insertBefore(b,grid.children[i]);});
  }

  function showPanel(open) {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  }

  shadow.append(template.querySelector('style'));
  spacer.after(control);
  trigger.addEventListener('click', () => showPanel(panel.hidden));
  control.querySelector('.close-quality').onclick = () => { showPanel(false); trigger.focus(); };
  for (const button of sources) {
    button.onclick = () => {
      showPanel(false);
      if (button.getAttribute('aria-pressed')==='true') return;
      void switchQualitySource(button.dataset.source==='lrv'?previewPath:originalPath);
    };
  }
  for (const option of options) {
    option.addEventListener('click', () => {
      preferred = option.dataset.scale || option.dataset.height;
      try { localStorage.setItem('gyroview-arm.render',preferred); } catch {}
      applyPreference();
      updateRenderSize();
      showPanel(false);
      trigger.focus();
    });
  }
  document.addEventListener('click', event => {
    if (!event.composedPath().includes(control)) showPanel(false);
  });
  control.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.stopPropagation();
    showPanel(false);
    trigger.focus();
  });
  const sizeObserver=new MutationObserver(()=>{
    const valid=Number(preferred)>1 && available(Number(preferred));
    if (valid !== (Number(canvas.dataset.renderHeight)>0)) applyPreference();
    updateRenderSize();
  });
  player.addEventListener('ready', () => {
    canvas=shadow.querySelector('canvas');
    sizeObserver.disconnect();
    sizeObserver.observe(canvas,{attributes:true,attributeFilter:['width','height','data-base-width','data-base-height']});
    const gl=canvas.getContext('webgl2');
    if (gl) gpuLimit=Math.min(8192,gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    applyPreference();
    control.hidden = false;
    refreshQuality();
  });
  player.addEventListener('statuschange', event => {
    if (['loading', 'idle', 'error'].includes(event.detail)) {
      control.hidden = true;
      showPanel(false);
    }
  });
});
customElements.whenDefined('gyro-view').then(() => {
  player.messages = {
    labels: { player:'全景视频播放器', loading:'正在加载', play:'播放', pause:'暂停', seek:'进度', position:'{time} / {duration}', mute:'静音', volume:'音量', resetView:'重置视角', motionLook:'跟随设备转动', stabilization:'防抖', viewMode:'镜头选择', fullscreen:'全屏', close:'关闭' },
    stabilizationModes: {off:'关闭', lock:'锁定', horizon:'地平线', follow:'跟随'},
    stabilizationModeDescriptions: {off:'保留相机运动', lock:'固定画面方向', horizon:'保持地平线水平', follow:'平滑跟随转向'},
    viewModes: {'raw-lenses':'原始镜头', equirectangular:'展开全景', normal:'普通视角', planet:'小星球'},
    viewModeDescriptions: {'raw-lenses':'显示两个鱼眼镜头', equirectangular:'展开完整全景画面', normal:'拖动画面查看四周', planet:'从上方俯看球形全景'},
    errors: Object.fromEntries(Object.keys(player.messages.errors).map(key => [key, '无法播放此视频，请检查素材和浏览器。']))
  };
});
previousButton.addEventListener('click', () => previousPath && openFromFileManager(previousPath).catch(showError));
nextButton.addEventListener('click', () => nextPath && openFromFileManager(nextPath).catch(showError));

const horizonButton = document.getElementById('horizon');
const horizonNumber = document.getElementById('horizonNumber');
const vibrationFilterButton = document.getElementById('vibrationFilter');
const autoCalibrationButton = document.getElementById('autoCalibration');
const autoCalibrationStatus = document.getElementById('autoCalibrationStatus');
// Set before the first recording opens, so its orientation is built in automatic mode.
window.gyroViewAutoCalibration = true;
window.gyroViewVibrationFilter = true;
vibrationFilterButton.disabled = true;
vibrationFilterButton.setAttribute('aria-pressed', 'true');
vibrationFilterButton.textContent = '抗振滤波：开启';
autoCalibrationStatus.textContent = '自动水平已默认开启，播放后将尝试分析画面。';
let autoCandidates = [], autoLastFrameTime = -Infinity, autoCompleted = false;
let autoStartingRoll = 0, autoAppliedRoll = null;
let autoPreviousFilter = false, autoUpdatingRoll = false, autoLoading = false;
function resetAutoFrames() { autoCandidates = []; autoLastFrameTime = -Infinity; }
function cancelAutoDetection() {
  if(player.hasAttribute('data-quick-preview'))return;
  if (window.gyroViewAutoCalibration && !autoCompleted) {
    autoCompleted = true; resetAutoFrames();
    autoCalibrationStatus.textContent = '视角或画面已改变，自动水平已暂停。关闭后重新开启即可重新识别。';
  }
}
autoCalibrationButton.addEventListener('click', async () => {
  if (autoLoading) return;
  if (!player.metadata) { message.textContent='请先打开素材。'; return; }
  const wasActive = window.gyroViewAutoCalibration === true;
  const oldTime = player.currentTime, wasPaused = player.paused, oldAutoplay = player.autoplay;
  const oldFilter = window.gyroViewVibrationFilter === true;
  if (!wasActive) { autoPreviousFilter = oldFilter; autoStartingRoll = Number(horizonRoll.value); autoAppliedRoll = null; }
  window.gyroViewAutoCalibration = !wasActive;
  window.gyroViewVibrationFilter = wasActive ? autoPreviousFilter : true;
  autoCompleted = true; resetAutoFrames(); autoLoading = true;
  autoCalibrationButton.disabled = true; vibrationFilterButton.disabled = true;
  autoCalibrationStatus.textContent = '正在重新读取素材并计算姿态，请稍候。';
  try {
    player.autoplay = !wasPaused;
    await player.load();
    player.currentTime = oldTime;
    autoCalibrationButton.setAttribute('aria-pressed', String(!wasActive));
    autoCalibrationButton.textContent = '自动水平：' + (!wasActive ? '开启' : '关闭');
    if (wasActive) {
      if (autoAppliedRoll !== null && Number(horizonRoll.value) === autoAppliedRoll) {
        autoUpdatingRoll = true; setHorizonRoll(autoStartingRoll); autoUpdatingRoll = false;
      }
      autoCalibrationStatus.textContent = '已恢复之前的抗振设置。';
    } else {
      autoCompleted = false; resetAutoFrames();
      autoCalibrationStatus.textContent = wasPaused ? '已开启自动水平，播放后将采集多个画面。' : '正在分析多个画面。判断不确定时会保留当前角度。';
    }
  } catch {
    window.gyroViewAutoCalibration = wasActive;
    window.gyroViewVibrationFilter = oldFilter;
    autoCalibrationStatus.textContent = '重新加载失败，请重新打开素材。';
  } finally {
    player.autoplay = oldAutoplay; autoLoading = false; autoCalibrationButton.disabled = false;
    vibrationFilterButton.disabled = window.gyroViewAutoCalibration === true;
    vibrationFilterButton.setAttribute('aria-pressed', String(window.gyroViewVibrationFilter === true));
    vibrationFilterButton.textContent = '抗振滤波：' + (window.gyroViewVibrationFilter ? '开启' : '关闭');
  }
});
player.addEventListener('frame', event => {
  if (!window.gyroViewAutoCalibration || autoCompleted || autoLoading || player.paused || !player.metadata || player.hasAttribute('data-quick-preview') || window.gyroViewTinyPlanet || player.viewMode !== 'normal') return;
  const time = Number(event.detail);
  if (!Number.isFinite(time)) return;
  if (time < autoLastFrameTime) resetAutoFrames();
  if (time - autoLastFrameTime < 1) return;
  autoLastFrameTime = time;
  try {
    const source = player.shadowRoot?.querySelector('canvas');
    if (!source || !source.width || !source.height) return;
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = Math.max(48, Math.round(256 * source.height / source.width));
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    if (!ctx) return;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    autoCandidates.push(estimateHorizon(ctx.getImageData(0, 0, canvas.width, canvas.height)));
    if (autoCandidates.length < 5) {
      autoCalibrationStatus.textContent = '正在检查画面 ' + autoCandidates.length + '/5…'; return;
    }
    const result = aggregateHorizons(autoCandidates);
    autoCompleted = true;
    if (!result || Math.abs(result.angle) > 12) {
      autoCalibrationStatus.textContent = '画面线索不足或结果不一致，已保留当前角度。可手动调节水平角度。'; return;
    }
    autoUpdatingRoll = true;
    setHorizonRoll(Number(horizonRoll.value) + result.angle);
    autoUpdatingRoll = false;
    autoAppliedRoll = Number(horizonRoll.value);
    autoCalibrationStatus.textContent = '画面估计已调整 ' + result.angle + '°；请检查结果，直线不一定是地平线。';
  } catch {
    autoCompleted = true; autoCalibrationStatus.textContent = '无法读取画面，已保留当前角度。可手动调节水平角度。';
  }
});
for (const eventName of ['viewchange', 'viewmodechange', 'seeking', 'stabilizationchange']) player.addEventListener(eventName, () => {
  if (!autoLoading) cancelAutoDetection();
});
player.addEventListener('ready', () => {
  if (player.hasAttribute('data-quick-preview')) {
    autoCalibrationStatus.textContent = '快速预览按播放位置读取姿态。加载完整防抖后可启用额外的画面识别。';
  } else if (window.gyroViewAutoCalibration && !autoLoading) {
    autoCompleted = false; resetAutoFrames();
    autoCalibrationStatus.textContent = player.paused ? '自动水平已开启，播放后将尝试采集多个画面。' : '自动水平已开启，正在等待多个画面。';
  }
});
player.addEventListener('statuschange', event => {
  if (event.detail === 'loading' && window.gyroViewAutoCalibration && !autoLoading) {
    if (autoAppliedRoll !== null && Number(horizonRoll.value) === autoAppliedRoll) {
      autoUpdatingRoll = true; setHorizonRoll(autoStartingRoll); autoUpdatingRoll = false;
    }
    autoCompleted = false; autoStartingRoll = Number(horizonRoll.value); autoAppliedRoll = null; resetAutoFrames();
  }
});
vibrationFilterButton.addEventListener('click', async () => {
  if (!player.metadata) { message.textContent='请先打开素材。'; return; }
  const old = window.gyroViewVibrationFilter === true;
  const oldTime = player.currentTime, wasPaused = player.paused, oldAutoplay = player.autoplay;
  window.gyroViewVibrationFilter = !old;
  vibrationFilterButton.disabled = true;
  vibrationFilterButton.textContent = '正在重新计算姿态…';
  try {
    player.autoplay = !wasPaused;
    await player.load();
    player.currentTime = oldTime;
    vibrationFilterButton.setAttribute('aria-pressed', String(!old));
    vibrationFilterButton.textContent = '抗振滤波：' + (!old ? '开启' : '关闭');
    message.textContent = '已重新计算。请查看当前画面，若效果不理想可切回原设置。';
  } catch {
    window.gyroViewVibrationFilter = old;
    vibrationFilterButton.textContent = '抗振滤波：' + (old ? '开启' : '关闭');
    message.textContent = '重新加载失败，请重新打开素材。';
  } finally { player.autoplay = oldAutoplay; vibrationFilterButton.disabled = false; }
});
document.getElementById('imuDiagnostic').addEventListener('click', () => {
  const info = player.metadata;
  const out = document.getElementById('imuDiagnosticResult');
  if (!info) { out.textContent = '请先打开素材。'; return; }
  if (player.hasAttribute('data-quick-preview')) {
    const directions = {
      upright: '正装', 'upside down': '倒装',
      'on its right side': '右侧安装', 'on its left side': '左侧安装',
      'with lens 0 up': '镜头 0 朝上', 'with lens 0 down': '镜头 0 朝下'
    };
    const direction = directions[info.quickMounting] ?? '样本不足，使用默认方向';
    const stats = info.previewStats?.();
    out.textContent = '相机：' + (info.model || '无法识别') + '。快速播放安装方向：' + direction + '。' +
      (stats ? '姿态窗口 ' + stats.from.toFixed(2) + ' 至 ' + stats.to.toFixed(2) + ' 秒，' +
        stats.samples+' 个采样，'+stats.bins+' 组，转弯补偿 '+stats.turns+' 组。' +
        (stats.down ? '重力方向 ['+stats.down.map(x=>x.toFixed(3)).join(', ')+']。' : '') + (stats.error ||
        (stats.pending?'正在读取下一段':stats.covered?'已覆盖当前画面':'暂用初始方向')) : '') +
      ' 视角 '+player.view.yaw.toFixed(1)+'° / '+player.view.pitch.toFixed(1)+'°，视场 '+player.view.fieldOfView.toFixed(1)+'°。';
    return;
  }
  const imu = info.imuFrame;
  out.textContent = '相机：' + (info.model || '无法识别') + '；陀螺仪：' + (info.hasGyro ? '有' : '无') + '；坐标映射：' + (imu ? imu.name : '不可用') + '；映射验证：' + (imu ? (imu.isVerified ? '已针对型号验证' : '未验证') : '不可用') + '；当前防抖：' + player.stabilization + '；镜头布局：' + (info.layout || '未知') + '。';
  const diagnostic = typeof player.motionDiagnostic === 'function' ? player.motionDiagnostic() : undefined;
  if (diagnostic) out.textContent += ' 当前时刻姿态诊断：' + JSON.stringify(diagnostic, (_key, value) => typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(3)) : value);
  else out.textContent += ' 无姿态时间数据。';
});
function updateHorizonButton() {
  const info = player.metadata;
  const available = info?.hasGyro === true || !!info?.quickMounting;
  const enabled = available && (player.stabilization === 'horizon' || player.stabilization === 'lock');
  const quickPreview = player.hasAttribute('data-quick-preview');
  if (!autoLoading) {
    autoCalibrationButton.disabled = quickPreview;
    vibrationFilterButton.disabled = quickPreview || window.gyroViewAutoCalibration;
  }
  horizonButton.disabled = !available;
  horizonButton.setAttribute('aria-pressed', String(enabled));
  horizonButton.textContent = !info ? '地平线校正：等待素材' : !available ? '地平线校正：无可用姿态' : '地平线校正：' + (enabled ? '开启' : '关闭');
  if (info) {
    modeLabel.textContent = !available ? '无姿态数据' : player.stabilization === 'off' ? '防抖已关' :
      quickPreview ? '快速预览' : '完整防抖';
  }
  if (info && quickPreview) {
    previewMode.textContent = !available ? '快速预览 · 无可靠姿态，可手动校正' :
      enabled ? '快速预览 · 分段自动水平' : '快速预览 · 仅校正安装方向';
    autoCalibrationStatus.textContent = '快速预览按播放位置读取姿态。加载完整防抖后可启用额外的画面识别。';
  } else if (info) {
    previewMode.textContent = !info.hasGyro ? '完整防抖 · 无可用姿态' :
      player.stabilization === 'off' ? '完整防抖 · 已关闭校正' : '完整防抖 · 已加载整段姿态';
  }
}
horizonButton.addEventListener('click', async () => {
  await customElements.whenDefined('gyro-view');
  if (!player.metadata) { message.textContent = '请先打开视频。'; return; }
  if (!player.metadata.hasGyro && !player.metadata.quickMounting) { message.textContent = '素材没有可用的陀螺仪数据，请使用手动角度或画面识别。'; return; }
  if (player.stabilization === 'horizon' || player.stabilization === 'lock') player.setStabilization('off');
  else player.setStabilization('horizon');
  updateHorizonButton();
});
player.addEventListener('stabilizationchange', updateHorizonButton);
player.addEventListener('ready', updateHorizonButton);
player.addEventListener('statuschange', event => { if (event.detail === 'idle' || event.detail === 'loading') { horizonButton.disabled = true; horizonButton.setAttribute('aria-pressed', 'false'); horizonButton.textContent = '地平线校正：等待素材'; } });
customElements.whenDefined('gyro-view').then(updateHorizonButton);
function setHorizonRoll(value) {
  if (!Number.isFinite(value)) return;
  if (window.gyroViewAutoCalibration && !autoUpdatingRoll && !autoLoading) { cancelAutoDetection(); autoAppliedRoll = null; }
  const angle = Math.round(Math.max(-180, Math.min(180, value)) * 10) / 10;
  horizonRoll.value = String(angle); horizonNumber.value = String(angle);
  window.gyroViewHorizonRoll = angle * Math.PI / 180;
  window.dispatchEvent(new Event('gyroview-redraw'));
}
horizonRoll.addEventListener('input', () => { if (!autoUpdatingRoll) { cancelAutoDetection(); autoAppliedRoll = null; } setHorizonRoll(Number(horizonRoll.value)); });
horizonNumber.addEventListener('change', () => { cancelAutoDetection(); autoAppliedRoll = null; if (horizonNumber.value !== '') setHorizonRoll(Number(horizonNumber.value)); });
document.getElementById('horizonReset').addEventListener('click', () => { cancelAutoDetection(); autoAppliedRoll = null; setHorizonRoll(0); });
let detectedHorizonAngle = null;
const applyDetected = document.getElementById('horizonApply');
applyDetected.addEventListener('click', () => {
  if (detectedHorizonAngle === null) return;
  setHorizonRoll(Number(horizonRoll.value) + detectedHorizonAngle);
  detectedHorizonAngle = null; applyDetected.hidden = true;
  message.textContent = '已应用识别结果，可用水平角度继续微调。';
});
document.getElementById('horizonPick').addEventListener('click', () => {
  if (!player.metadata || window.gyroViewTinyPlanet || player.viewMode !== 'normal') { message.textContent = '请先打开素材并切换到普通视角。'; return; }
  const canvas = player.shadowRoot?.querySelector('canvas');
  if (!canvas) { message.textContent = '无法读取画面。'; return; }
  const bounds = canvas.getBoundingClientRect();
  const overlay = document.createElement('div');
  Object.assign(overlay.style, {position:'fixed',left:bounds.left+'px',top:bounds.top+'px',width:bounds.width+'px',height:bounds.height+'px',zIndex:'2147483647',cursor:'crosshair',background:'rgba(0,0,0,0.08)'});
  const hint = document.createElement('div'); hint.textContent = '依次点击地平线上的两个点，按 Esc 取消';
  Object.assign(hint.style,{position:'absolute',top:'8px',left:'8px',background:'#111c',color:'#fff',padding:'8px',pointerEvents:'none'}); overlay.appendChild(hint);
  let first = null;
  const close = () => { overlay.remove(); document.removeEventListener('keydown', escape); };
  const escape = event => { if (event.key === 'Escape') {close();message.textContent='已取消标记。';} };
  overlay.addEventListener('click', event => {
    const r=overlay.getBoundingClientRect(), point={x:event.clientX-r.left,y:event.clientY-r.top};
    if (!first) {first=point;hint.textContent='请点击地平线上的第二个点';return;}
    let dx=point.x-first.x,dy=point.y-first.y;
    if (Math.abs(dx)<r.width*0.1) {message.textContent='两点水平距离太近，请重新标记。';close();return;}
    if(dx<0){dx=-dx;dy=-dy;}
    const angle=Math.atan2(dy,dx)*180/Math.PI;
    setHorizonRoll(Number(horizonRoll.value)+angle);close();
    message.textContent='已根据两点校正，请检查画面并微调。';
  });
  document.body.appendChild(overlay); document.addEventListener('keydown',escape); message.textContent='请在画面上标记两个地平线点。';
});
document.getElementById('horizonDetect').addEventListener('click', () => {
  detectedHorizonAngle = null; applyDetected.hidden = true;
  if (!player.metadata || window.gyroViewTinyPlanet || player.viewMode !== 'normal') { message.textContent = '请先打开素材并切换到普通视角。'; return; }
  try {
    const source = player.shadowRoot?.querySelector('canvas');
    if (!source || !source.width || !source.height) throw new Error('无法读取当前画面');
    const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = Math.max(80, Math.round(256 * source.height / source.width));
    const ctx = canvas.getContext('2d', {willReadFrequently:true}); ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const w=canvas.width, h=canvas.height, data=ctx.getImageData(0,0,w,h).data, grey=new Float32Array(w*h);
    for(let i=0;i<grey.length;i++) grey[i]=0.299*data[i*4]+0.587*data[i*4+1]+0.114*data[i*4+2];
    let bestScore=0, bestAngle=0;
    for(let deg=-30;deg<=30;deg+=1) {
      const slope=Math.tan(deg*Math.PI/180), bins=new Float32Array(h*3), counts=new Uint16Array(h*3);
      for(let y=2;y<h-2;y+=2) for(let x=2;x<w-2;x+=2) {
        const gx=grey[y*w+x+1]-grey[y*w+x-1], gy=grey[(y+1)*w+x]-grey[(y-1)*w+x];
        const edge=Math.abs(gy-slope*gx); if(edge<18 || Math.abs(gy)<Math.abs(gx)*0.55) continue;
        const bin=Math.round(y-slope*(x-w/2))+h; if(bin>=0 && bin<bins.length){bins[bin]+=Math.min(edge,100);counts[bin]++;}
      }
      // Keep candidates spanning much of the image, then favor boundaries whose regions differ.
      for(let i=0;i<bins.length;i++) {
        if(counts[i] < w*0.13) continue;
        let above=0,below=0,samples=0, sky=0;
        for(let x=8;x<w-8;x+=16) {
          const y=Math.round(i-h+slope*(x-w/2));
          if(y<10 || y>=h-10) continue;
          const top=(y-7)*w+x, bottom=(y+7)*w+x;
          above+=grey[top]; below+=grey[bottom];
          const j=top*4; if(data[j+2]>data[j]*1.08 && data[j+2]>data[j+1]*0.98) sky++;
          samples++;
        }
        if(samples<5) continue;
        const contrast=Math.abs(above-below)/samples;
        const score=bins[i]*(0.55+Math.min(contrast/40,1)*0.3+0.15*sky/samples);
        if(score>bestScore){bestScore=score;bestAngle=deg;}
      }
    }
    if(bestScore < w*1.4) { message.textContent='没有识别到足够明显的地平线，请调整视角或手动输入角度。'; return; }
    detectedHorizonAngle = bestAngle; applyDetected.hidden = false;
    message.textContent='识别到候选倾角 ' + bestAngle + '°。建筑等可能误识别，确认后点“应用识别结果”，或使用“两点标记”。';
  } catch { message.textContent='无法读取当前画面进行识别，请确认视频已显示，或手动调整角度。'; }
});

if (!window.isSecureContext) {
  securityNotice.hidden = false;
  securityNotice.textContent = '当前连接未启用安全上下文。请通过飞牛 HTTPS 地址打开，并在 HTTPS 页面重新打开素材。默认 HTTPS 端口为 5667，自定义端口请以飞牛设置为准。';
} else if (typeof VideoDecoder === 'undefined') {
  securityNotice.hidden = false;
  securityNotice.textContent = '当前浏览器没有提供 WebCodecs 视频解码器，请尝试使用更新的 Chrome 或 Edge。';
}

function addButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.style.marginRight = '8px';
  button.addEventListener('click', action);
  entries.appendChild(button);
}

async function showRoots() {
  const response = await fetch('api/roots');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '无法获取授权目录');
  entries.replaceChildren();
  document.getElementById('directory').textContent = '授权目录';
  if (!data.roots.length) message.textContent = '尚无授权目录，请在飞牛应用设置里添加后重启应用。';
  for (const root of data.roots) addButton('📁 ' + root, () => { browseRoot = root; openDirectory(root).catch(showError); });
}

let browseRoot = '';
async function openDirectory(path) {
  const response = await fetch('api/list?path=' + encodeURIComponent(path));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '无法读取目录');
  entries.replaceChildren();
  document.getElementById('directory').textContent = path;
  addButton('返回授权目录', () => showRoots().catch(showError));
  const parent = path.substring(0, path.lastIndexOf('/'));
  if (parent && path !== browseRoot) addButton('上一级', () => openDirectory(parent).catch(showError));
  const names = new Set(data.entries.filter(item => !item.dir).map(item => item.name.toLowerCase()));
  for (const item of data.entries) {
    if (item.dir) {
      addButton('📁 ' + item.name, () => openDirectory(item.path).catch(showError));
    } else {
      const primary = item.name.replace(/_10_(\d+(?:-[^.]+)?\.insv)$/i, '_00_$1').toLowerCase();
      if (primary !== item.name.toLowerCase() && names.has(primary)) continue;
      addButton('🎬 ' + item.name, async () => {
        try {
          await openFromFileManager(item.path);
          document.body.classList.remove('browsing');
          document.body.classList.add('single');
          viewer.scrollIntoView({behavior:'smooth', block:'start'});
        } catch (error) { showError(error); }
      });
    }
  }
}

function showError(error) { message.textContent = error.message; }

async function loadRecordingDetails(url, generation) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('无法读取同目录素材');
    const data = await response.json();
    if (generation !== openGeneration) return;
    updateLrvNotice(data.main, data.original, data.isPreview, true);
    previewPath = !data.isPreview ? data.proxy : null;
    openPreviewButton.hidden = !previewPath || previewControls.hidden;
    refreshQuality();
    previousPath = data.previous; nextPath = data.next;
    previousButton.disabled = !previousPath; nextButton.disabled = !nextPath;
  } catch {
    if (generation === openGeneration && !lrvNotice.hidden) {
      lrvHint.textContent = '暂时无法查找同目录的 INSV 原片。';
    }
  }
}

async function locateRecording(endpoint, generation) {
  locating?.abort();
  const session=locating=new AbortController();
  for (let attempt=0;attempt<3;attempt++) {
    session.signal.throwIfAborted();
    const ctrl=new AbortController();
    const abort=()=>ctrl.abort();
    session.signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,3500+attempt*2300);
    let retry=true;
    try {
      const response=await fetch(endpoint+'&details=0',{signal:ctrl.signal,cache:'no-store',credentials:'same-origin'});
      if(!response.ok) {
        retry=response.status===429 || response.status>=500;
        const data=await response.json().catch(()=>({}));
        throw Error(data.error || '素材定位失败（HTTP '+response.status+'）');
      }
      const data=await response.json();
      if(!data.main) throw Error('没有读到素材信息');
      return data;
    } catch(error) {
      if(!retry || session.signal.aborted || generation!==openGeneration) throw error;
      if(attempt===2) throw Error('飞牛没有及时返回素材信息，请检查连接后再试。');
      openTiming.value='等待飞牛响应，正在重新定位（'+(attempt+1)+'/2）…';
    } finally {
      clearTimeout(timer);
      session.signal.removeEventListener('abort',abort);
    }
  }
}

async function openFromFileManager(path, resume=null) {
  const generation = ++openGeneration;
  if (!resume) { sourceSwitch=null;removeTransition(); }
  const endpoint = 'api/open?path=' + encodeURIComponent(path);
  const started = performance.now();
  playerLoadStarted = null;
  openTiming.hidden = false;
  firstPaint.hidden = true;
  indexLog.value = '';
  openTiming.value = '正在定位素材…';
  message.textContent = '正在定位素材…';
  let data;
  try {
    data = await locateRecording(endpoint,generation);
    await waitForPlayer();
  } catch (error) {
    if (generation !== openGeneration) return;
    openTiming.value = '素材定位失败，用时 ' + elapsedText(started) + '。';
    throw error;
  }
  if (generation !== openGeneration) return;
  const url = mediaUrl;
  currentPath = data.main;
  openStarted=started;
  verifiedRevisions=new Map([data.main,data.second].filter(Boolean).map((p,i)=>[url(p),data.revisions?.[i]]));
  activeRevisions=verifiedRevisions;
  compareIndex.disabled = false;
  player.fetch = indexFetch;
  beginPreview(resume);
  updateLrvNotice(data.main, null, data.isPreview, true);
  if (data.isPreview) lrvHint.textContent = '正在查找同目录的 INSV 原片…';
  diagnoseButton.hidden = false; diagnostic.hidden = true;
  previousPath = nextPath = null;
  previousButton.disabled = nextButton.disabled = true;
  startPlayerTiming('素材定位 ' + elapsedText(started) + '。');
  player.autoplay = resume ? resume.playing : true;
  player.src2 = data.second ? url(data.second) : null;
  player.src = url(data.main);
  // ElementLoads batches src/src2 in a microtask. Set the pending time now,
  // before the initial decode, instead of downloading the start and seeking twice.
  if (resume) {
    player.currentTime = resume.position;
    if(resume.view) {
      player.setViewMode(resume.mode);
      player.lookAt(resume.view.yaw,resume.view.pitch);
      player.fov=resume.view.fieldOfView;
    }
  }
  message.textContent = '正在读取素材并准备播放…';
  void loadRecordingDetails(endpoint, generation);
  if (resume) {
    try { await player.load(); }
    catch (error) { if (generation===openGeneration) throw error; }
  }
}

player.addEventListener('warning', (event) => {
  if (event.detail?.code === 'autoplay-blocked') {
    message.textContent = '浏览器阻止了自动播放，请点击播放按钮。';
  }
});

const initialPath = new URLSearchParams(location.search).get('path');
if (initialPath) {
  document.body.classList.add('single');
  openFromFileManager(initialPath).catch(showError);
}

document.getElementById('roots').addEventListener('click', () => showRoots().catch(showError));
document.getElementById('browseMaterials').addEventListener('click', () => {
  document.body.classList.remove('single');
  document.body.classList.add('browsing');
  showRoots().catch(showError);
  document.getElementById('nasPanel').scrollIntoView({behavior:'smooth', block:'start'});
});
document.getElementById('playFile').addEventListener('click', async () => {
  const main = document.getElementById('mainFile').files[0];
  const second = document.getElementById('secondFile').files[0];
  if (!main) {
    message.textContent = '请先选择全景视频原片。';
    return;
  }
  await customElements.whenDefined('gyro-view');
  previousButton.disabled = nextButton.disabled = true;
  ++openGeneration; currentPath = null; activeRevisions=new Map(); diagnoseButton.hidden = true; diagnostic.hidden = true;
  playerLoadStarted = null; openTiming.hidden = true;
  updateLrvNotice(main.name);
  beginPreview();
  startPlayerTiming();
  player.loadFiles({ main, ...(second ? { second } : {}) });
  message.textContent = '正在读取素材。';
});

document.getElementById('playUrl').addEventListener('click', async () => {
  const main = document.getElementById('mainUrl').value.trim();
  const second = document.getElementById('secondUrl').value.trim();
  if (!main) {
    message.textContent = '请输入原片直链。';
    return;
  }
  await customElements.whenDefined('gyro-view');
  previousButton.disabled = nextButton.disabled = true;
  ++openGeneration; currentPath = null; activeRevisions=new Map(); diagnoseButton.hidden = true; diagnostic.hidden = true;
  playerLoadStarted = null; openTiming.hidden = true;
  let name = main;
  try { name = decodeURIComponent(new URL(main, location.href).pathname); } catch { /* Keep the input for the suffix check. */ }
  updateLrvNotice(name);
  beginPreview();
  startPlayerTiming();
  player.src2 = second || null;
  player.src = main;
  message.textContent = '正在读取素材。';
});

function showResolution(metadata) {
  resolution.textContent = '分辨率未知';
  const tracks = metadata?.tracks;
  if (!Array.isArray(tracks) || !tracks.length) return;
  const track = tracks[0];
  const width = Number(track.codedWidth), height = Number(track.codedHeight);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  const single = metadata.layout === 'split-files' || metadata.layout === 'multi-track';
  const size = document.createElement('b');
  size.textContent = width + ' × ' + height;
  resolution.replaceChildren(single ? '单镜头分辨率 ' : '分辨率 ', size);
}
function finishOpenTiming(label) {
  if (playerLoadStarted === null) return;
  const stage = pendingStage ? '最后阶段：' + pendingStage + '。' : '';
  openTiming.value = lookupTiming + (playerStages.length ? playerStages.join('，') + '。' : '') + stage + label + ' ' + elapsedText(playerLoadStarted) + '。';
  playerLoadStarted = null;
}
player.addEventListener('ready', () => {
  previewControls.hidden = false;
  openPreviewButton.hidden = !previewPath;
  message.replaceChildren(document.getElementById('readyMessage').content.cloneNode(true));
  showResolution(player.metadata);
  finishOpenTiming('播放器准备');
});
player.addEventListener('statuschange', event => { if (event.detail === 'loading' || event.detail === 'idle') resolution.textContent = ''; });
player.addEventListener('error', (event) => {
  removeTransition();
  if (playerLoadStarted !== null) {
    previewControls.hidden = false;
    openPreviewButton.hidden = !previewPath;
  }
  modeLabel.textContent = '防抖设置';
  previewMode.textContent = '本次加载失败，可尝试切换模式';
  finishOpenTiming('播放准备失败，用时');
  resolution.textContent = '';
  if (event.detail?.code === 'webcodecs-unavailable' && !window.isSecureContext) {
    message.textContent = '当前连接未启用浏览器视频解码功能，请使用飞牛 HTTPS 地址重新打开素材。';
    return;
  }
  if (event.detail?.code === 'source-unreadable' && currentPath) {
    const status = String(event.detail?.message || '').match(/answered (\d{3})/);
    message.textContent = '素材读取失败' + (status ? '（HTTP ' + status[1] + '）' : '') + '。请点击“检查素材连接”，或使用手机浏览器重新登录飞牛后重试。';
    return;
  }
  message.textContent = '打开失败，请检查文件、浏览器解码能力或直链权限。' +
    (event.detail?.code ? ' 错误：' + event.detail.code : '');
});
