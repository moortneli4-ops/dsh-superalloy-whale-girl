// 钢盆小鲸鱼 Live2D 桌宠 — DSH Host plugin.
//
// Serves the Live2D runtime, the model and the pet glue script from this
// package over the DSH web server, then asks the page to load the pet.
// Both injection channels are registered: the structured `webserver/index-inject`
// row (the desktop shell's only channel) and `webServer.tapIndex` (the web form).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const PREFIX = '/l2d-pet'
const SCRIPT_URL = `${PREFIX}/pet.js` // served fresh from disk per request

// route path -> [served file relative to this package, content type]
const ASSETS = {
  'pet.js': ['assets/pet.js', 'text/javascript; charset=utf-8'],
  'vendor/pixi.min.js': ['assets/vendor/pixi.min.js', 'text/javascript; charset=utf-8'],
  'vendor/live2dcubismcore.min.js': ['assets/vendor/live2dcubismcore.min.js', 'text/javascript; charset=utf-8'],
  'vendor/pixi-live2d-display.cubism4.min.js': ['assets/vendor/pixi-live2d-display.cubism4.min.js', 'text/javascript; charset=utf-8'],
  'model/whale.model3.json': ['assets/model/whale.model3.json', 'application/json; charset=utf-8'],
  'model/whale.physics3.json': ['assets/model/whale.physics3.json', 'application/json; charset=utf-8'],
  'model/whale.cdi3.json': ['assets/model/whale.cdi3.json', 'application/json; charset=utf-8'],
  'model/whale.moc3': ['assets/model/whale.moc3', 'application/octet-stream'],
  'model/whale.1024/texture_00.png': ['assets/model/whale.1024/texture_00.png', 'image/png'],
  'model/whale.1024/texture_01.png': ['assets/model/whale.1024/texture_01.png', 'image/png'],
  'model/expressions/head.exp3.json': ['assets/model/expressions/head.exp3.json', 'application/json; charset=utf-8'],
  'model/expressions/basin.exp3.json': ['assets/model/expressions/basin.exp3.json', 'application/json; charset=utf-8'],
  'model/expressions/mark.exp3.json': ['assets/model/expressions/mark.exp3.json', 'application/json; charset=utf-8'],
  'sfx/basin-1.wav': ['assets/sfx/basin-1.wav', 'audio/wav'],
  'sfx/basin-2.wav': ['assets/sfx/basin-2.wav', 'audio/wav'],
  'sfx/basin-3.wav': ['assets/sfx/basin-3.wav', 'audio/wav'],
  'sfx/basin-4.wav': ['assets/sfx/basin-4.wav', 'audio/wav'],
  'sfx/basin-5.wav': ['assets/sfx/basin-5.wav', 'audio/wav'],
  'sfx/pipe-hit.wav': ['assets/sfx/pipe-hit.wav', 'audio/wav'],
  'sfx/soft-hit.wav': ['assets/sfx/soft-hit.wav', 'audio/wav'],
  'basin.png': ['assets/basin.png', 'image/png'],
}

const MOUNT_SCRIPT = `(function(){try{
var d=document.body||document.head||document.documentElement;if(!d)return;
if(document.getElementById('dsh-l2d-pet-root'))return;
var s=document.createElement('script');
s.src=${JSON.stringify(SCRIPT_URL)};
s.async=true;
s.onload=function(){try{
  if(!window.__DSH_L2D_PET__)return;
  if(window.__DSH_L2D_PET_BOOTED__)return;
  window.__DSH_L2D_PET_BOOTED__=1;
  window.__DSH_L2D_PET__.mount({base:${JSON.stringify(PREFIX)}}).catch(function(){});
}catch(e){}};
s.onerror=function(){};
d.appendChild(s);
}catch(e){}})()`

function serve(relFile, contentType) {
  return (req, res) => {
    let body
    try {
      body = fs.readFileSync(path.join(here, relFile))
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    if (req.method === 'HEAD') res.end()
    else res.end(body)
  }
}

function infoHandler(req, res) {
  const body = JSON.stringify({
    name: 'dsh-superalloy-whale-girl',
    version: '1.4.3',
    prefix: PREFIX,
    script: SCRIPT_URL,
    routes: Object.keys(ASSETS).length,
    model: '钢盆小鲸鱼 / 俱往矣铁盆鲸鱼',
    mode: 'attaches to dsh-whale-widget, standalone otherwise',
  })
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

const INDEX_TAG = `<script async src="${SCRIPT_URL}" onload="try{if(window.__DSH_L2D_PET__&&!window.__DSH_L2D_PET_BOOTED__){window.__DSH_L2D_PET_BOOTED__=1;window.__DSH_L2D_PET__.mount({base:'${PREFIX}'}).catch(function(){})}}catch(e){}" onerror="void 0"></script>`

export function apply(ctx) {
  const disposers = []
  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try { dispose() } catch (err) { /* ignore */ }
    }
    disposers.length = 0
  })

  // Desktop shell: the boot payload is collected once at host start, and the
  // renderer applies only structured rows. A plain `script` row cannot fail the
  // boot if our route is gone, which a `script-src` row would.
  ctx.on('webserver/index-inject', (table) => {
    try {
      if (!Array.isArray(table)) return
      for (const row of table) {
        if (!row) continue
        if (row.kind === 'script-src' && row.src === SCRIPT_URL) return
        if (row.kind === 'script' && typeof row.text === 'string' && row.text.indexOf(SCRIPT_URL) !== -1) return
      }
      table.push({ kind: 'script', placement: 'body', text: MOUNT_SCRIPT })
    } catch (err) { /* ignore */ }
  })

  ctx.inject(['webServer'], (web) => {
    for (const [routePath, [file, type]] of Object.entries(ASSETS)) {
      disposers.push(web.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/${routePath}`,
        handler: serve(file, type),
      }))
    }
    disposers.push(web.webServer.register({
      kind: 'exact',
      path: `${PREFIX}/info`,
      handler: infoHandler,
    }))
    if (typeof web.webServer.tapIndex === 'function') {
      disposers.push(web.webServer.tapIndex((html) => {
        if (typeof html !== 'string' || html.indexOf(SCRIPT_URL) !== -1) return html
        if (html.indexOf('</body>') !== -1) return html.replace('</body>', `${INDEX_TAG}</body>`)
        return html + INDEX_TAG
      }))
    }
  })
}
