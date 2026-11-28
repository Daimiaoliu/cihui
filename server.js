'use strict';
/**
 * 本地词典服务：静态页 + 有道词典代理 + LLM 流式精讲转发
 * 无第三方依赖，只用 Node 内置模块。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normalize, guessDir } = require('./public/normalize.js');
const { buildMessages, buildChatMessages } = require('./public/prompts.js');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const CACHE = path.join(ROOT, 'data', 'cache');
const PORT = Number(process.env.PORT || 7788);
const HOST = '127.0.0.1';

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

for (const d of ['dict', 'ai', 'audio']) fs.mkdirSync(path.join(CACHE, d), { recursive: true });

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon',
};

/* ---------------- 磁盘缓存 ---------------- */
function cacheGet(kind, key) {
  const f = path.join(CACHE, kind, sha1(key) + '.json');
  try {
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    return o;
  } catch { return null; }
}
function cacheSet(kind, key, data) {
  const f = path.join(CACHE, kind, sha1(key) + '.json');
  try { fs.writeFileSync(f, JSON.stringify(data)); } catch (e) { console.error('cache write', e.message); }
}
function cacheGetBin(kind, key) {
  const f = path.join(CACHE, kind, sha1(key) + '.bin');
  try { return fs.readFileSync(f); } catch { return null; }
}
function cacheSetBin(kind, key, buf) {
  const f = path.join(CACHE, kind, sha1(key) + '.bin');
  try { fs.writeFileSync(f, buf); } catch (e) { console.error('cache bin', e.message); }
}

/* ---------------- 工具 ---------------- */
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function fetchTimeout(url, opt = {}, ms = 12000) {
  const t = AbortSignal.timeout(ms);
  const signal = opt.signal ? AbortSignal.any([opt.signal, t]) : t;
  return fetch(url, { ...opt, signal });
}



/* ---------------- 有道请求 ---------------- */
async function youdaoJson(q) {
  const url = 'https://dict.youdao.com/jsonapi?q=' + encodeURIComponent(q) + '&dicts=' + encodeURIComponent(JSON.stringify({ count: 99, dicts: [['ec', 'ce', 'ce_new', 'simple', 'phrs', 'syno', 'etym', 'discriminate', 'blng_sents_part', 'exam_type']] }));
  const r = await fetchTimeout(url, { headers: { 'User-Agent': UA, 'Referer': 'https://dict.youdao.com/' } }, 12000);
  if (!r.ok) throw new Error('youdao http ' + r.status);
  return r.json();
}

/* ---------------- 路由 ---------------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://' + HOST);
  const p = u.pathname;

  try {
    if (p === '/api/health') return sendJSON(res, 200, { ok: true, port: PORT });

    if (p === '/api/dict') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return sendJSON(res, 400, { ok: false, error: '缺少 q' });
      const fresh = u.searchParams.get('fresh') === '1';
      const dir = u.searchParams.get('dir') || guessDir(q);
      const key = dir + '|' + q.toLowerCase();
      if (!fresh) {
        const c = cacheGet('dict', key);
        if (c) return sendJSON(res, 200, { ...c.value, cached: true });
      }
      let payload;
      try {
        const j = await youdaoJson(q);
        payload = { ok: true, ...normalize(j, q, dir) };
      } catch (e) {
        return sendJSON(res, 200, { ok: false, dir, q, error: '词典源暂时不可用：' + e.message });
      }
      if (payload.found) cacheSet('dict', key, { value: payload, ts: Date.now() });
      return sendJSON(res, 200, payload);
    }

    if (p === '/api/suggest') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return sendJSON(res, 200, { ok: true, entries: [] });
      try {
        const r = await fetchTimeout(
          'https://dict.youdao.com/suggest?num=6&doctype=json&ver=3.0&q=' + encodeURIComponent(q),
          { headers: { 'User-Agent': UA } }, 6000);
        const j = await r.json();
        const entries = (j?.data?.entries || []).map((e) => ({ entry: e.entry, explain: stripTags(e.explain) }));
        return sendJSON(res, 200, { ok: true, entries });
      } catch (e) {
        return sendJSON(res, 200, { ok: true, entries: [], error: e.message });
      }
    }

    if (p === '/api/audio') {
      const w = (u.searchParams.get('w') || '').trim();
      const type = u.searchParams.get('type') === '1' ? '1' : '2';
      if (!w) return sendJSON(res, 400, { ok: false });
      const key = w + '|' + type;
      let buf = cacheGetBin('audio', key);
      if (!buf) {
        try {
          const r = await fetchTimeout('https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(w) + '&type=' + type,
            { headers: { 'User-Agent': UA, 'Referer': 'https://dict.youdao.com/' } }, 10000);
          if (!r.ok) throw new Error('http ' + r.status);
          buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 512) throw new Error('empty audio');
          cacheSetBin('audio', key, buf);
        } catch (e) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=604800' });
      return res.end(buf);
    }

    if (p === '/api/ai' && req.method === 'POST') {
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJSON(res, 400, { ok: false, error: 'bad json' }); }

      const base = (req.headers['x-llm-base'] || '').toString().trim();
      const apiKey = (req.headers['x-llm-key'] || '').toString().trim();
      const model = (req.headers['x-llm-model'] || '').toString().trim() || 'deepseek-chat';
      if (!base || !apiKey) return sendJSON(res, 400, { ok: false, error: '还没配置接口地址或 API Key' });

      const q = String(body.q || '').trim();
      if (!q) return sendJSON(res, 400, { ok: false, error: '缺少 q' });
      const dir = body.dir || guessDir(q);
      const fresh = !!body.fresh;
      const ckey = dir + '|' + model + '|' + q.toLowerCase();

      if (!fresh) {
        const c = cacheGet('ai', ckey);
        if (c) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'hit' });
          return res.end(c.value);
        }
      }

      const messages = buildMessages(q, dir, body.trs || []);
      const full = await relayStream(res, { base, apiKey, model, messages, maxTokens: 900, temperature: 0.4 });
      if (full && full.trim().length > 40) cacheSet('ai', ckey, { value: full, ts: Date.now() });
      return;
    }

    if (p === '/api/chat' && req.method === 'POST') {
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJSON(res, 400, { ok: false, error: 'bad json' }); }

      const base = (req.headers['x-llm-base'] || '').toString().trim();
      const apiKey = (req.headers['x-llm-key'] || '').toString().trim();
      const model = (req.headers['x-llm-model'] || '').toString().trim() || 'deepseek-chat';
      if (!base || !apiKey) return sendJSON(res, 400, { ok: false, error: '还没配置接口地址或 API Key' });

      const q = String(body.q || '').trim();
      if (!q) return sendJSON(res, 400, { ok: false, error: '缺少 q' });
      const messages = buildChatMessages(q, body.dir || guessDir(q), body.trs || [], body.messages || []);
      await relayStream(res, { base, apiKey, model, messages, maxTokens: 800, temperature: 0.6 });
      return;
    }

    if (p === '/api/cache/clear' && req.method === 'POST') {
      let n = 0;
      for (const d of ['dict', 'ai', 'audio']) {
        const dir = path.join(CACHE, d);
        for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); n++; } catch {} }
      }
      return sendJSON(res, 200, { ok: true, removed: n });
    }

    /* ---------- 静态文件 ---------- */
    let rel = decodeURIComponent(p);
    if (rel === '/') rel = '/index.html';
    const file = path.join(PUB, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUB)) return sendJSON(res, 403, { ok: false });
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': path.extname(file) === '.html' ? 'no-store' : 'public, max-age=60',
      });
      res.end(data);
    });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJSON(res, 500, { ok: false, error: e.message });
    else res.end();
  }
});


/* ---------------- 流式转发 ---------------- */
async function relayStream(res, { base, apiKey, model, messages, maxTokens = 900, temperature = 0.4 }) {
  const ctl = new AbortController();
  let gone = false;
  res.on('close', () => { if (!res.writableEnded) { gone = true; ctl.abort(); } });

  let upstream;
  try {
    upstream = await fetchTimeout(chatURL(base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({ model, messages, stream: true, temperature, max_tokens: maxTokens }),
      signal: ctl.signal,
    }, 90000);
  } catch (e) {
    if (!gone && !res.headersSent) sendJSON(res, 502, { ok: false, error: '连不上模型接口：' + e.message });
    return '';
  }
  if (!upstream.ok) {
    const t = await upstream.text().catch(() => '');
    if (!gone) sendJSON(res, 502, { ok: false, error: '模型接口返回 ' + upstream.status + '：' + t.slice(0, 300) });
    return '';
  }

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    'Connection': 'keep-alive',
  });

  const reader = upstream.body.getReader();
  const dec = new TextDecoder();
  let sse = '';
  let full = '';
  const consume = (chunk) => {
    sse += chunk;
    const lines = sse.split('\n');
    sse = lines.pop() || '';
    for (const line of lines) {
      const l = line.trim();
      if (!l.startsWith('data:')) continue;
      const data = l.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        const d = j.choices?.[0]?.delta?.content;
        if (d) { full += d; res.write(d); }
      } catch { /* 忽略不完整行 */ }
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(dec.decode(value, { stream: true }));
    }
    consume('\n');
  } catch (e) {
    if (!gone) { try { res.write('\n[错误] 流中断：' + e.message); } catch {} }
  }
  if (!gone) res.end();
  return full;
}

function chatURL(base) {
  const b = base.replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}


server.listen(PORT, HOST, () => {
  console.log(`[dict] http://${HOST}:${PORT}`);
});
server.on('error', (e) => {
  console.error('[dict] 启动失败：', e.message);
  process.exit(1);
});

