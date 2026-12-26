import { assetUrl } from './assetUrl'
import {
  broadcastChange,
  loadAllCaptures,
  loadProtagonistsFrames,
  loadSettings,
  saveCaptureRecord,
  saveProtagonistsFrames,
  saveSettingsSnapshot
} from './storage'

function blobToDataUrl(blobOrStr) {
  if (!blobOrStr) return Promise.resolve('')
  if (typeof blobOrStr === 'string') return Promise.resolve(blobOrStr)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blobOrStr)
  })
}

async function urlToDataUrl(url, maxDim = null, mime = 'image/png', quality = 0.88) {
  const resp = await fetch(url)
  const blob = await resp.blob()
  if (!maxDim) {
    return blobToDataUrl(blob)
  }
  const bmp = await createImageBitmap(blob)
  const sc = Math.min(1, maxDim / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(bmp.width * sc))
  c.height = Math.max(1, Math.round(bmp.height * sc))
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close?.()
  return c.toDataURL(mime, quality)
}

async function frameToCompactDataUrl(frame, maxDim = 420) {
  const rawDataUrl = await blobToDataUrl(frame)
  if (!rawDataUrl) return ''
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => {
      const sc = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(img.width * sc))
      c.height = Math.max(1, Math.round(img.height * sc))
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      // WebP con transparencia pesa ~4 veces menos que PNG, ideal para compartir todo el escenario
      const webp = c.toDataURL('image/webp', 0.86)
      resolve(webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png'))
    }
    img.onerror = () => resolve(rawDataUrl)
    img.src = rawDataUrl
  })
}

async function dataUrlToBlob(dataUrl) {
  const resp = await fetch(dataUrl)
  return resp.blob()
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function canNativeShareFiles(file) {
  try {
    return Boolean(navigator.canShare && navigator.canShare({ files: [file] }))
  } catch {
    return false
  }
}

export async function nativeShareFile(blob, filename, title = 'Bodas de Oro · Escenario') {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' })
  if (canNativeShareFiles(file)) {
    await navigator.share({
      title,
      text: 'Recuerdo del escenario de las Bodas de Oro con todas las tomas.',
      files: [file]
    })
    return true
  }
  triggerDownload(blob, filename)
  return false
}

/**
 * Exporta un archivo JSON de respaldo completo con todas las tomas (invitados + balcón + ajustes).
 */
export async function buildBackupJsonBlob(onProgress) {
  onProgress?.('Reuniendo todas las tomas guardadas…')
  const [settings, protagonists, captures] = await Promise.all([
    loadSettings(),
    loadProtagonistsFrames(),
    loadAllCaptures(0)
  ])

  const serializedCaptures = []
  for (let i = 0; i < captures.length; i++) {
    onProgress?.(`Empaquetando toma ${i + 1} de ${captures.length}…`)
    const frames = await Promise.all((captures[i].frames || []).map(blobToDataUrl))
    serializedCaptures.push({
      id: captures[i].id,
      createdAt: captures[i].createdAt,
      frames: frames.filter(Boolean)
    })
  }

  const serializedProtagonists = protagonists
    ? (await Promise.all(protagonists.map(blobToDataUrl))).filter(Boolean)
    : []

  const payload = {
    app: 'bodas-de-oro-escenario',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    protagonists: serializedProtagonists,
    captures: serializedCaptures
  }

  return new Blob([JSON.stringify(payload)], { type: 'application/json' })
}

/**
 * Importa y restaura un respaldo JSON previamente guardado.
 */
export async function restoreBackupJsonFile(file, onProgress) {
  const text = await file.text()
  const data = JSON.parse(text)
  if (!data || !Array.isArray(data.captures)) {
    throw new Error('El archivo no parece ser un respaldo válido del escenario.')
  }

  if (data.settings) {
    await saveSettingsSnapshot(data.settings)
  }

  if (Array.isArray(data.protagonists) && data.protagonists.length > 0) {
    onProgress?.('Restaurando fotos del Balcón…')
    const pBlobs = await Promise.all(data.protagonists.map(dataUrlToBlob))
    await saveProtagonistsFrames(pBlobs)
  }

  for (let i = 0; i < data.captures.length; i++) {
    const row = data.captures[i]
    onProgress?.(`Restaurando invitado ${i + 1} de ${data.captures.length}…`)
    const fBlobs = await Promise.all((row.frames || []).map(dataUrlToBlob))
    if (fBlobs.length > 0) {
      await saveCaptureRecord({
        id: row.id || crypto.randomUUID(),
        createdAt: row.createdAt || new Date().toISOString(),
        frames: fBlobs
      })
    }
  }

  broadcastChange('captures-updated', { restored: true })
  return data.captures.length
}

/**
 * Genera un único archivo HTML interactivo 100% autocontenido (sin servidor ni internet)
 * que incluye la escenografía Parallax en capas + todas las tomas bailando + galería de poses,
 * listo para enviar por WhatsApp, Mail, AirDrop o guardar de recuerdo para siempre.
 */
export async function buildStandaloneInteractiveHtmlBlob(onProgress) {
  onProgress?.('Preparando capas de la escenografía artesanal…')
  const [settings, protagonists, captures] = await Promise.all([
    loadSettings(),
    loadProtagonistsFrames(),
    loadAllCaptures(0)
  ])

  const [
    sky,
    sea,
    sand,
    sandFront,
    balconyUpper,
    balconyLower,
    balconyBanner,
    biplane,
    sun,
    palm
  ] = await Promise.all([
    urlToDataUrl(assetUrl('stage/layer-sky.jpg'), 1280, 'image/jpeg', 0.86),
    urlToDataUrl(assetUrl('stage/layer-sea.png'), 1280, 'image/webp', 0.86),
    urlToDataUrl(assetUrl('stage/layer-sand.png'), 1280, 'image/webp', 0.86),
    urlToDataUrl(assetUrl('stage/layer-sand-front.png'), 1280, 'image/webp', 0.86),
    urlToDataUrl(assetUrl('stage/layer-balcony-upper.png'), 711, 'image/webp', 0.9),
    urlToDataUrl(assetUrl('stage/layer-balcony-lower.png'), 711, 'image/webp', 0.9),
    urlToDataUrl(assetUrl('stage/layer-balcony-banner.png'), 460, 'image/webp', 0.9),
    urlToDataUrl(assetUrl('stage/layer-biplane.png'), 740, 'image/webp', 0.9),
    urlToDataUrl(assetUrl('stage/layer-sun.png'), 320, 'image/webp', 0.9),
    urlToDataUrl(assetUrl('stage/layer-palm.png'), 580, 'image/webp', 0.88)
  ])

  let protDataUrls = protagonists
    ? (await Promise.all(protagonists.map(f => frameToCompactDataUrl(f, 420)))).filter(Boolean)
    : []
  if (protDataUrls.length === 0) {
    protDataUrls = [
      await urlToDataUrl(assetUrl('stage/protagonists-default.png'), 460, 'image/webp', 0.9)
    ]
  }

  const guestsData = []
  for (let i = 0; i < captures.length; i++) {
    onProgress?.(`Incrustando tomas del invitado ${i + 1} de ${captures.length}…`)
    const frames = (
      await Promise.all((captures[i].frames || []).map(f => frameToCompactDataUrl(f, 380)))
    ).filter(Boolean)
    if (frames.length > 0) {
      guestsData.push({
        id: captures[i].id,
        createdAt: captures[i].createdAt,
        frames
      })
    }
  }

  onProgress?.('Ensamblando recuerdo interactivo HTML…')

  const sceneBundle = JSON.stringify({
    title: settings.protagonistNames || 'Bodas de Oro · 50 Años',
    airplaneBanner: settings.bannerTitle || '50 años de lealtad',
    dancerSize: settings.dancerSize ?? 1,
    autoShrinkCrowd: settings.autoShrinkCrowd ?? true,
    assets: { sky, sea, sand, sandFront, balconyUpper, balconyLower, balconyBanner, biplane, sun, palm },
    protagonists: protDataUrls,
    guests: guestsData
  })

  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${(settings.protagonistNames || 'Bodas de Oro · 50 Años').replace(/[<>&"]/g, '')} — Escenario Interactivo</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;background:#2c1814;color:#f6ebd2;font-family:Georgia,'Times New Roman',serif;overflow:hidden;height:100vh;width:100vw}
  #stage{display:block;width:100vw;height:100vh}
  .hud{position:fixed;bottom:14px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;background:rgba(246,235,210,0.93);color:#381b16;border:2px solid #dc7466;padding:7px 16px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,0.45);font-size:13.5px;z-index:10}
  .hud button{font:inherit;font-weight:800;font-size:12px;background:#dfb14b;color:#381b16;border:1px solid #966a1e;padding:5px 12px;border-radius:999px;cursor:pointer}
  .drawer{position:fixed;inset:auto 16px 64px 16px;max-height:46vh;overflow-y:auto;background:rgba(246,235,210,0.97);color:#381b16;border:2.5px solid #dc7466;border-radius:16px;padding:14px;display:none;z-index:12;box-shadow:0 16px 40px rgba(0,0,0,0.55)}
  .drawer.open{display:block}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:10px;margin-top:10px}
  .card{background:#fff9ec;border:1.5px solid #dc7466;border-radius:10px;padding:8px;display:flex;gap:4px;justify-content:center;align-items:center}
  .card img{width:31%;height:68px;object-fit:contain}
</style>
</head>
<body>
<canvas id="stage"></canvas>
<div class="hud">
  <span><strong>${guestsData.length}</strong> en la playa · Mové el mouse o incliná para ver el Parallax</span>
  <button id="toggleTakes">Ver todas las tomas (${guestsData.length})</button>
  <button id="fsBtn">Pantalla completa</button>
</div>
<div class="drawer" id="drawer">
  <strong>Todas las tomas capturadas en la fiesta (${guestsData.length} secuencias)</strong>
  <div class="grid" id="takesGrid"></div>
</div>
<script>
const DATA = ${sceneBundle};
const STAGE_W = 1280, STAGE_H = 720;
const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');
let mouseX = 0, mouseY = 0, camX = 0, camY = 0, planeX = STAGE_W * 0.55;

window.addEventListener('pointermove', e => {
  mouseX = (e.clientX / Math.max(1, innerWidth)) * 2 - 1;
  mouseY = (e.clientY / Math.max(1, innerHeight)) * 2 - 1;
});
document.getElementById('fsBtn').onclick = () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
  else document.exitFullscreen?.();
};
const drawer = document.getElementById('drawer');
document.getElementById('toggleTakes').onclick = () => drawer.classList.toggle('open');
const grid = document.getElementById('takesGrid');
DATA.guests.forEach((g, idx) => {
  const d = document.createElement('div');
  d.className = 'card';
  g.frames.forEach(src => { const im = new Image(); im.src = src; d.appendChild(im); });
  grid.appendChild(d);
});

function loadImg(src) {
  return new Promise(res => {
    if (!src) return res(null);
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => res(null);
    i.src = src;
  });
}

function makePaperCutout(img) {
  const maxD = 380;
  const sc = Math.min(1, maxD / Math.max(img.width||1, img.height||1));
  const w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc)), pad = 14;
  const sil = document.createElement('canvas'); sil.width = w; sil.height = h;
  const sCtx = sil.getContext('2d'); sCtx.drawImage(img,0,0,w,h); sCtx.globalCompositeOperation='source-in'; sCtx.fillStyle='#f5ead0'; sCtx.fillRect(0,0,w,h);
  const out = document.createElement('canvas'); out.width = w + pad*2; out.height = h + pad*2;
  const o = out.getContext('2d');
  for (let i=0;i<12;i++){ const a=(i/12)*Math.PI*2; o.drawImage(sil, pad+Math.cos(a)*5.5, pad+Math.sin(a)*5.5); }
  o.drawImage(img, pad, pad, w, h);
  return out;
}

function stampBanner(blankImg, label) {
  const w = blankImg.width, h = blankImg.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h + 10;
  const o = c.getContext('2d'); o.drawImage(blankImg, 0, 2);
  if (!label) return c;
  let sz = label.length > 22 ? 19 : 24;
  o.font = 'italic 900 ' + sz + 'px Georgia, serif';
  const chars = Array.from(label);
  const tw = chars.reduce((a,ch)=>a+o.measureText(ch).width,0) + Math.max(0,chars.length-1)*1;
  let cur = w/2 - tw/2;
  chars.forEach(ch => {
    const cw = o.measureText(ch).width, mx = cur + cw/2, dx = mx - w/2, u = dx / 145;
    o.save(); o.translate(mx, 52.2 - 12.25*u*u); o.rotate(-0.00116*dx);
    o.textAlign='center'; o.textBaseline='middle';
    o.fillStyle='rgba(72,41,12,0.5)'; o.fillText(ch, 0.7, 1.1);
    o.fillStyle='#9b6f21'; o.fillText(ch, 0, 0);
    o.restore();
    cur += cw + 1;
  });
  return c;
}

function computeSlots(n) {
  if (n <= 0) return [];
  const shoreX = [235,1045,345,935,175,1105,395,885];
  const q = n <= 10 ? 0 : Math.min(shoreX.length, Math.floor((n - 9) * 0.4));
  const bc = n - q;
  const items = [];
  if (bc === 1) items.push({x:640, idx:0});
  else if (bc === 2) items.push({x:474, idx:0}, {x:806, idx:1});
  else {
    const m = bc === 3 ? 290 : bc === 4 ? 225 : bc <= 6 ? 185 : 160;
    const sp = 1280 - m * 2;
    for (let j = 0; j < bc; j++) {
      const bx = m + (j / (bc - 1)) * sp + (bc > 4 ? ((j % 3) - 1) * 10 : 0);
      items.push({x:Math.round(bx), idx:j});
    }
  }
  const ord = [...items].sort((a,b) => {
    const da = Math.abs(a.x - 640), db = Math.abs(b.x - 640);
    return Math.abs(da - db) > 4 ? da - db : a.x - b.x;
  });
  return Array.from({length:n}, (_,i) => {
    if (i < q) { const s = i % shoreX.length; return {plane:'shore', x:shoreX[s], y:558+(s%3)*11, sf:0.68+(s%2)*0.05}; }
    const {x:bx, idx} = ord[i - q];
    const ro = (idx % 2) * 22 + (idx % 3 === 1 ? 6 : 0);
    const cn = (bx - 640) / 250;
    const by = Math.min(712, 666 + ro + Math.round(18 * Math.exp(-cn * cn)));
    return {plane:'beach', x:bx, y:by, sf:0.9 + ((by - 666) / 50) * 0.1};
  });
}

(async () => {
  const A = {};
  for (const [k,v] of Object.entries(DATA.assets)) A[k] = await loadImg(v);
  const bannerCanvas = stampBanner(A.balconyBanner, DATA.title);
  const protImgs = (await Promise.all(DATA.protagonists.map(loadImg))).filter(Boolean).map(makePaperCutout);
  const guests = await Promise.all(DATA.guests.map(async (g, idx) => ({
    frames: (await Promise.all(g.frames.map(loadImg))).filter(Boolean).map(makePaperCutout),
    phaseMs: (idx * 190) % 700
  })));
  const slots = computeSlots(guests.length);

  function drawDancers(plane, now, ox, oy) {
    const count = guests.length;
    const cf = DATA.autoShrinkCrowd ? 1 / (1 + Math.max(0, count - 2) * 0.038) : 1;
    const dyn = cf * (DATA.dancerSize || 1);
    const list = guests.map((g,i)=>({g, s:slots[i]})).filter(x=>x.s.plane===plane).sort((a,b)=>a.s.y-b.s.y);
    list.forEach(({g, s}) => {
      if (!g.frames.length) return;
      const im = g.frames[Math.floor((now + g.phaseMs)/235) % g.frames.length];
      const sc = Math.min((335*s.sf*dyn)/im.width, (385*s.sf*dyn)/im.height);
      const step = Math.floor((now + g.phaseMs)/165);
      const bounce = (step % 2) * (5 + s.sf * 4);
      const tilt = (step%4===0 ? 1 : step%4===2 ? -1 : 0) * 0.06;
      ctx.save();
      ctx.translate(s.x + ox, s.y + oy);
      ctx.fillStyle = 'rgba(62,33,18,0.32)';
      ctx.beginPath(); ctx.ellipse(2, 0, Math.max(18, im.width*sc*0.36), 8, 0, 0, Math.PI*2); ctx.fill();
      ctx.translate(0, -bounce); ctx.rotate(tilt);
      ctx.drawImage(im, -im.width*sc/2, -im.height*sc, im.width*sc, im.height*sc);
      ctx.restore();
    });
  }

  function loop(now) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(innerWidth*dpr) || canvas.height !== Math.round(innerHeight*dpr)) {
      canvas.width = Math.round(innerWidth*dpr); canvas.height = Math.round(innerHeight*dpr);
    }
    const t = now / 1000;
    const tx = Math.sin(t * 0.34) * 32 + mouseX * 28;
    const ty = Math.cos(t * 0.24) * 7 + mouseY * 6;
    camX += (tx - camX) * 0.05; camY += (ty - camY) * 0.05;

    const scale = Math.max(innerWidth / STAGE_W, innerHeight / STAGE_H);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, (innerWidth - STAGE_W*scale)/2 * dpr, (innerHeight - STAGE_H*scale)/2 * dpr);
    ctx.clearRect(-200, -200, STAGE_W+400, STAGE_H+400);

    const px = z => -camX * z, py = z => -camY * z * 0.4;
    if (A.sky) ctx.drawImage(A.sky, STAGE_W/2 - A.sky.width*1.08/2 + px(0.08), -18 + py(0.08), A.sky.width*1.08, A.sky.height*1.08);

    const sunOrb = Math.sin(t * 0.09), sunX = STAGE_W*0.54 + sunOrb*350, sunY = 124 + sunOrb*sunOrb*62;
    if (A.sun) {
      ctx.save(); ctx.translate(sunX + px(0.16), sunY + py(0.16)); ctx.rotate(t * 0.095);
      const sw = A.sun.width*0.68, sh = A.sun.height*0.68;
      ctx.drawImage(A.sun, -sw/2, -sh/2, sw, sh); ctx.restore();
    }

    planeX -= 1.75; if (planeX < -720) planeX = STAGE_W + 240;
    if (A.biplane) {
      ctx.save(); ctx.translate(planeX + px(0.25), 104 + Math.sin(t*1.8)*7 + py(0.25));
      const bw = A.biplane.width*0.76, bh = A.biplane.height*0.76;
      ctx.drawImage(A.biplane, -bw*0.22, -bh/2, bw, bh); ctx.restore();
    }

    if (A.sea) ctx.drawImage(A.sea, STAGE_W/2 - A.sea.width*1.1/2 + Math.sin(t*1.05)*14 + px(0.38), 355 + Math.cos(t*1.35)*3.5 + py(0.38), A.sea.width*1.1, A.sea.height*1.1);
    if (A.sand) ctx.drawImage(A.sand, STAGE_W/2 - A.sand.width*1.12/2 + px(0.56), 512 + py(0.56), A.sand.width*1.12, A.sand.height*1.12);

    if (A.palm) {
      const pw = A.palm.width*0.52, ph = A.palm.height*0.52;
      ctx.save(); ctx.translate(205+px(0.56), 595+py(0.56)); ctx.rotate(Math.sin(t*1.35)*0.028); ctx.drawImage(A.palm, -pw*0.48, -ph*0.96, pw, ph); ctx.restore();
      ctx.save(); ctx.translate(STAGE_W-205+px(0.56), 595+py(0.56)); ctx.scale(-1,1); ctx.rotate(Math.sin(t*1.35+0.9)*0.028); ctx.drawImage(A.palm, -pw*0.48, -ph*0.96, pw, ph); ctx.restore();
    }
    drawDancers('shore', now, px(0.56), py(0.56));

    // Balcón en 2 capas (arco superior atrás, pareja en medio sin cortar cabezas, baranda abajo adelante)
    const bs = 0.88, bx = STAGE_W/2 + px(0.76), by = 626 + py(0.76);
    if (A.balconyUpper) {
      const bw = A.balconyUpper.width*bs, bh = A.balconyUpper.height*bs;
      ctx.drawImage(A.balconyUpper, bx - bw*0.449, by - bh, bw, bh);
    }
    if (protImgs.length) {
      const pim = protImgs[Math.floor(now / (protImgs.length<=2?1800:255)) % protImgs.length];
      const psc = Math.min((305*bs)/pim.width, (260*bs)/pim.height);
      ctx.drawImage(pim, bx - pim.width*psc/2, by - 164*bs - pim.height*psc, pim.width*psc, pim.height*psc);
    }
    if (A.balconyLower) {
      const bw = A.balconyLower.width*bs, bh = A.balconyLower.height*bs;
      ctx.drawImage(A.balconyLower, bx - bw*0.449, by - bh, bw, bh);
    }
    const plW = bannerCanvas.width*bs*0.86, plH = bannerCanvas.height*bs*0.86;
    ctx.drawImage(bannerCanvas, bx - plW/2, by - 152*bs - plH/2, plW, plH);

    if (A.sandFront) ctx.drawImage(A.sandFront, STAGE_W/2 - A.sandFront.width*1.16/2 + px(0.98), 578 + py(0.98), A.sandFront.width*1.16, A.sandFront.height*1.16);
    drawDancers('beach', now, px(0.98), py(0.98));

    if (A.palm) {
      const pw = A.palm.width*1.03, ph = A.palm.height*1.03;
      ctx.save(); ctx.translate(76+px(1.32), STAGE_H+34+py(1.32)); ctx.rotate(Math.sin(t*1.15+0.4)*0.032); ctx.drawImage(A.palm, -pw*0.42, -ph*0.97, pw, ph); ctx.restore();
      ctx.save(); ctx.translate(STAGE_W-76+px(1.32), STAGE_H+34+py(1.32)); ctx.scale(-1,1); ctx.rotate(Math.sin(t*1.15+1.4)*0.032); ctx.drawImage(A.palm, -pw*0.42, -ph*0.97, pw, ph); ctx.restore();
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
</script>
</body>
</html>`

  return new Blob([html], { type: 'text/html;charset=utf-8' })
}
