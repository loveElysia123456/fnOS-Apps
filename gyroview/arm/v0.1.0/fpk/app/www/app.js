import { estimateHorizon, aggregateHorizons } from './horizon-auto.js';
const player = document.getElementById('player');
const message = document.getElementById('message');
const resolution = document.getElementById('resolution');
const entries = document.getElementById('entries');
const securityNotice = document.getElementById('securityNotice');
const horizonRoll = document.getElementById('horizonRoll');
const planetButton = document.getElementById('planet');
const lrvNotice = document.getElementById('lrvNotice');
const openOriginalButton = document.getElementById('openOriginal');
const lrvHint = document.getElementById('lrvHint');
let originalPath = null;
function updateLrvNotice(name, original = null, serverPreview = false, fromNas = false) {
  const filename = (name || '').split(/[\\/]/).pop();
  const isPreview = serverPreview || /\.lrv$/i.test(filename) ||
    /^LRV_\d{8}_\d{6}_(?:01|11)_\d+(?:-[^.]+)?\.insv$/i.test(filename);
  lrvNotice.hidden = !isPreview;
  originalPath = isPreview ? original : null;
  openOriginalButton.hidden = !originalPath;
  lrvHint.hidden = Boolean(originalPath);
  lrvHint.textContent = fromNas
    ? '同目录未找到匹配的 INSV 原片，请将原片放在同一目录并保留相机文件名。'
    : '如需查看原画质，请打开对应的 INSV 原片。';
}
openOriginalButton.addEventListener('click', () => {
  if (originalPath) openFromFileManager(originalPath).catch(showError);
});
let previousView;
let currentPath = null;
let openGeneration = 0;
const diagnoseButton = document.getElementById('diagnose');
const diagnostic = document.getElementById('diagnostic');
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
const fullscreenButton = document.getElementById('fullscreen');
customElements.whenDefined('gyro-view').then(() => {
  player.messages = {
    labels: { player:'全景视频播放器', loading:'正在加载', play:'播放', pause:'暂停', seek:'进度', position:'{time} / {duration}', mute:'静音', volume:'音量', resetView:'重置视角', motionLook:'跟随设备转动', stabilization:'防抖', viewMode:'视角', fullscreen:'全屏', close:'关闭' },
    stabilizationModes: {off:'关闭', lock:'锁定', horizon:'地平线', follow:'跟随'},
    stabilizationModeDescriptions: {off:'保留相机运动', lock:'固定画面方向', horizon:'保持地平线水平', follow:'平滑跟随转向'},
    viewModes: {'raw-lenses':'原始镜头', equirectangular:'展开全景', normal:'普通视角'},
    viewModeDescriptions: {'raw-lenses':'显示两个鱼眼镜头', equirectangular:'展开完整全景画面', normal:'拖动画面查看四周'},
    errors: Object.fromEntries(Object.keys(player.messages.errors).map(key => [key, '无法播放此视频，请检查素材和浏览器。']))
  };
});
function updateFullscreenButton() {
  fullscreenButton.textContent = document.fullscreenElement || viewer.classList.contains('page-fullscreen') ? '退出全屏' : '全屏';
}
function setPageFullscreen(enabled) {
  viewer.classList.toggle('page-fullscreen', enabled);
  document.body.classList.toggle('page-fullscreen-active', enabled);
  updateFullscreenButton();
}
fullscreenButton.addEventListener('click', async () => {
  if (viewer.classList.contains('page-fullscreen')) { setPageFullscreen(false); return; }
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch { message.textContent = '请使用浏览器退出全屏。'; }
    return;
  }
  if (viewer.requestFullscreen) {
    try { await viewer.requestFullscreen(); return; } catch { /* Use page-sized view if denied. */ }
  }
  setPageFullscreen(true);
  message.textContent = '当前客户端不支持系统全屏，已切换为页面最大化。';
});
document.addEventListener('fullscreenchange', updateFullscreenButton);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && viewer.classList.contains('page-fullscreen')) setPageFullscreen(false); });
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
vibrationFilterButton.textContent = '抗振滤波实验：开启';
autoCalibrationStatus.textContent = '自动水平已默认开启，播放后将尝试分析画面。';
let autoCandidates = [], autoLastFrameTime = -Infinity, autoCompleted = false;
let autoStartingRoll = 0, autoAppliedRoll = null;
let autoPreviousFilter = false, autoUpdatingRoll = false, autoLoading = false;
function resetAutoFrames() { autoCandidates = []; autoLastFrameTime = -Infinity; }
function cancelAutoDetection() {
  if (window.gyroViewAutoCalibration && !autoCompleted) {
    autoCompleted = true; resetAutoFrames();
    autoCalibrationStatus.textContent = '画面或视角已改变，本次画面自动估计已停止；可关闭后重新开启实验。';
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
    autoCalibrationButton.textContent = '自动水平实验：' + (!wasActive ? '开启' : '关闭');
    if (wasActive) {
      if (autoAppliedRoll !== null && Number(horizonRoll.value) === autoAppliedRoll) {
        autoUpdatingRoll = true; setHorizonRoll(autoStartingRoll); autoUpdatingRoll = false;
      }
      autoCalibrationStatus.textContent = '已恢复之前的抗振设置。';
    } else {
      autoCompleted = false; resetAutoFrames();
      autoCalibrationStatus.textContent = wasPaused ? '实验已开启，播放后将尝试采集多个画面。' : '实验已开启，正在等待多个画面；结果不确定时不会调整。';
    }
  } catch {
    window.gyroViewAutoCalibration = wasActive;
    window.gyroViewVibrationFilter = oldFilter;
    autoCalibrationStatus.textContent = '重新加载失败，请重新打开素材。';
  } finally {
    player.autoplay = oldAutoplay; autoLoading = false; autoCalibrationButton.disabled = false;
    vibrationFilterButton.disabled = window.gyroViewAutoCalibration === true;
    vibrationFilterButton.setAttribute('aria-pressed', String(window.gyroViewVibrationFilter === true));
    vibrationFilterButton.textContent = '抗振滤波实验：' + (window.gyroViewVibrationFilter ? '开启' : '关闭');
  }
});
player.addEventListener('frame', event => {
  if (!window.gyroViewAutoCalibration || autoCompleted || autoLoading || player.paused || !player.metadata || window.gyroViewTinyPlanet || player.viewMode !== 'normal') return;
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
      autoCalibrationStatus.textContent = '画面线索不足或结果不一致，未自动转动；抗振与姿态实验仍在运行。'; return;
    }
    autoUpdatingRoll = true;
    setHorizonRoll(Number(horizonRoll.value) + result.angle);
    autoUpdatingRoll = false;
    autoAppliedRoll = Number(horizonRoll.value);
    autoCalibrationStatus.textContent = '画面估计已调整 ' + result.angle + '°；请检查结果，直线不一定是地平线。';
  } catch {
    autoCompleted = true; autoCalibrationStatus.textContent = '无法读取画面，未自动调整；抗振与姿态实验仍在运行。';
  }
});
for (const eventName of ['viewchange', 'viewmodechange', 'seeking', 'stabilizationchange']) player.addEventListener(eventName, () => {
  if (!autoLoading) cancelAutoDetection();
});
player.addEventListener('ready', () => {
  if (window.gyroViewAutoCalibration && !autoLoading) {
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
    vibrationFilterButton.textContent = '抗振滤波实验：' + (!old ? '开启' : '关闭');
    message.textContent = '已重新计算，请对比同一位置；实验模式不保证正确，可能使其他场景变差。';
  } catch {
    window.gyroViewVibrationFilter = old;
    vibrationFilterButton.textContent = '抗振滤波实验：' + (old ? '开启' : '关闭');
    message.textContent = '重新加载失败，请重新打开素材。';
  } finally { player.autoplay = oldAutoplay; vibrationFilterButton.disabled = false; }
});
document.getElementById('imuDiagnostic').addEventListener('click', () => {
  const info = player.metadata;
  const out = document.getElementById('imuDiagnosticResult');
  if (!info) { out.textContent = '请先打开素材。'; return; }
  const imu = info.imuFrame;
  out.textContent = '相机：' + (info.model || '无法识别') + '；陀螺仪：' + (info.hasGyro ? '有' : '无') + '；坐标映射：' + (imu ? imu.name : '不可用') + '；映射验证：' + (imu ? (imu.isVerified ? '已针对型号验证' : '未验证') : '不可用') + '；当前防抖：' + player.stabilization + '；镜头布局：' + (info.layout || '未知') + '。';
  const diagnostic = typeof player.motionDiagnostic === 'function' ? player.motionDiagnostic() : undefined;
  if (diagnostic) out.textContent += ' 当前时刻姿态诊断：' + JSON.stringify(diagnostic, (_key, value) => typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(3)) : value);
  else out.textContent += ' 无姿态时间数据。';
});
function updateHorizonButton() {
  const info = player.metadata;
  const available = info?.hasGyro === true;
  const enabled = available && (player.stabilization === 'horizon' || player.stabilization === 'lock');
  horizonButton.disabled = !available;
  horizonButton.setAttribute('aria-pressed', String(enabled));
  horizonButton.textContent = !info ? '地平线校正：等待素材' : !available ? '地平线校正：无可用陀螺仪' : '地平线校正：' + (enabled ? '开启' : '关闭');
}
horizonButton.addEventListener('click', async () => {
  await customElements.whenDefined('gyro-view');
  if (!player.metadata) { message.textContent = '请先打开视频。'; return; }
  if (!player.metadata.hasGyro) { message.textContent = '素材没有可用的陀螺仪数据，请使用手动角度或画面识别。'; return; }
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

planetButton.addEventListener('click', async () => {
  await customElements.whenDefined('gyro-view');
  if (!player.metadata) {
    message.textContent = '请先打开视频。';
    return;
  }
  const enabled = !window.gyroViewTinyPlanet;
  if (enabled) {
    previousView = { ...player.view, mode: player.viewMode };
    window.gyroViewTinyPlanet = true;
    player.setViewMode('normal');
    player.lookAt(previousView.yaw, -90);
    player.fov = 89;
    player.fov = 90;
  } else {
    window.gyroViewTinyPlanet = false;
    player.setViewMode(previousView.mode);
    player.lookAt(previousView.yaw, previousView.pitch);
    player.fov = previousView.fieldOfView;
  }
  planetButton.setAttribute('aria-pressed', String(enabled));
  planetButton.textContent = '小星球：' + (enabled ? '开启' : '关闭');
});

player.addEventListener('viewmodechange', () => {
  if (window.gyroViewTinyPlanet && player.viewMode !== 'normal') {
    window.gyroViewTinyPlanet = false;
    planetButton.setAttribute('aria-pressed', 'false');
    planetButton.textContent = '小星球：关闭';
  }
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

async function openFromFileManager(path) {
  const generation = ++openGeneration;
  const response = await fetch('api/open?path=' + encodeURIComponent(path));
  if (generation !== openGeneration) return;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '无法打开文件');
  await customElements.whenDefined('gyro-view');
  const url = mediaUrl;
  currentPath = data.main;
  updateLrvNotice(data.main, data.original, data.isPreview, true);
  diagnoseButton.hidden = false; diagnostic.hidden = true;
  previousPath = data.previous; nextPath = data.next;
  previousButton.disabled = !previousPath; nextButton.disabled = !nextPath;
  player.autoplay = true;
  player.src2 = data.second ? url(data.second) : null;
  player.src = url(data.main);
  message.textContent = '正在打开素材。';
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
  ++openGeneration; currentPath = null; diagnoseButton.hidden = true; diagnostic.hidden = true;
  updateLrvNotice(main.name);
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
  ++openGeneration; currentPath = null; diagnoseButton.hidden = true; diagnostic.hidden = true;
  let name = main;
  try { name = decodeURIComponent(new URL(main, location.href).pathname); } catch { /* Keep the input for the suffix check. */ }
  updateLrvNotice(name);
  player.src2 = second || null;
  player.src = main;
  message.textContent = '正在读取素材。';
});

function resolutionText(metadata) {
  const tracks = metadata?.tracks;
  if (!Array.isArray(tracks) || !tracks.length) return '分辨率：无法读取';
  const track = tracks[0];
  const width = Number(track.codedWidth), height = Number(track.codedHeight);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '分辨率：无法读取';
  const maximum = Math.max(width, height);
  const k = maximum >= 7600 && maximum <= 8200 ? '8' : maximum >= 3800 && maximum <= 4100 ? '4' : maximum >= 5700 && maximum <= 5800 ? '5.7' : maximum >= 1900 && maximum <= 2050 ? '2' : (maximum / 1000).toFixed(1).replace(/\.0$/, '');
  const detail = metadata.layout === 'split-files' || metadata.layout === 'multi-track' ? '，单镜头编码尺寸' : '，编码尺寸';
  return '分辨率：' + width + ' × ' + height + '（约 ' + k + 'K' + detail + '）';
}
player.addEventListener('ready', () => { message.textContent = '素材已打开。'; resolution.textContent = resolutionText(player.metadata); });
player.addEventListener('statuschange', event => { if (event.detail === 'loading' || event.detail === 'idle') resolution.textContent = ''; });
player.addEventListener('error', (event) => {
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
