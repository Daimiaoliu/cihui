/* 数据层：网页版走本地 Node 服务，安卓版走原生请求直连，两条路返回同样的结构 */
(function () {
  'use strict';

  const N = window.DictNormalize;
  const YD = 'https://dict.youdao.com';
  const YD_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    'Referer': 'https://dict.youdao.com/',
  };

  const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const nativeHttp = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp) || null;

  /* ---------- 本地缓存（仅安卓版用） ---------- */
  const DICT_KEY = 'dict.cache.v1';
  const AI_KEY = 'dict.aicache.v1';
  const readJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } };
  const writeJSON = (k, o, max) => {
    const keys = Object.keys(o);
    if (keys.length > max) {
      keys.sort((a, b) => (o[a].t || 0) - (o[b].t || 0))
        .slice(0, keys.length - max)
        .forEach((x) => delete o[x]);
    }
    try { localStorage.setItem(k, JSON.stringify(o)); } catch { /* 配额满了就算了 */ }
  };

  /* ---------- 有道 ---------- */
  async function youdaoJson(q) {
    const http = nativeHttp();
    if (!http) throw new Error('原生请求不可用');
    const r = await http.get({
      url: YD + '/jsonapi',
      params: { q },
      headers: YD_HEADERS,
      connectTimeout: 15000,
      readTimeout: 15000,
    });
    if (r.status !== 200) throw new Error('词典源返回 ' + r.status);
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }

  async function lookup(q, dir, fresh) {
    if (!isNative()) {
      const r = await fetch('/api/dict?q=' + encodeURIComponent(q) + '&dir=' + dir + (fresh ? '&fresh=1' : ''));
      return r.json();
    }
    const key = dir + '|' + q.toLowerCase();
    const cache = readJSON(DICT_KEY);
    if (!fresh && cache[key]) return Object.assign({}, cache[key].v, { cached: true });
    try {
      const j = await youdaoJson(q);
      const payload = Object.assign({ ok: true }, N.normalize(j, q, dir));
      if (payload.found) {
        cache[key] = { v: payload, t: Date.now() };
        writeJSON(DICT_KEY, cache, 150);
      }
      return payload;
    } catch (e) {
      return { ok: false, dir: dir, q: q, error: '词典源暂时不可用：' + e.message };
    }
  }

  async function suggest(q) {
    if (!isNative()) {
      const r = await fetch('/api/suggest?q=' + encodeURIComponent(q));
      return r.json();
    }
    const http = nativeHttp();
    if (!http) return { ok: true, entries: [] };
    const r = await http.get({
      url: YD + '/suggest',
      params: { num: '6', doctype: 'json', ver: '3.0', q: q },
      headers: YD_HEADERS,
      connectTimeout: 8000,
      readTimeout: 8000,
    });
    const j = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    return {
      ok: true,
      entries: ((j && j.data && j.data.entries) || []).map((e) => ({ entry: e.entry, explain: N.stripTags(e.explain) })),
    };
  }

  function audioURL(word, type) {
    return isNative()
      ? YD + '/dictvoice?audio=' + encodeURIComponent(word) + '&type=' + type
      : '/api/audio?w=' + encodeURIComponent(word) + '&type=' + type;
  }

  /* ---------- 大模型 ---------- */
  function chatURL(base) {
    const b = String(base || '').replace(/\/+$/, '');
    return /\/chat\/completions$/.test(b) ? b : b + '/chat/completions';
  }

  async function nativeStream(opts, onChunk) {
    const res = await fetch(chatURL(opts.base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + opts.apiKey },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        stream: true,
        temperature: opts.temperature == null ? 0.4 : opts.temperature,
        max_tokens: opts.maxTokens || 900,
      }),
      signal: opts.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error('模型接口返回 ' + res.status + '：' + t.slice(0, 200));
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let sse = '';
    let full = '';
    const eat = (chunk) => {
      sse += chunk;
      const lines = sse.split('\n');
      sse = lines.pop() || '';
      for (const line of lines) {
        const l = line.trim();
        if (!l.startsWith('data:')) continue;
        const d = l.slice(5).trim();
        if (!d || d === '[DONE]') continue;
        try {
          const j = JSON.parse(d);
          const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (c) { full += c; onChunk(c); }
        } catch { /* 半个包，等下一块 */ }
      }
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      eat(dec.decode(value, { stream: true }));
    }
    eat('\n');
    return full;
  }

  async function webStream(url, body, cfg, signal, onChunk) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-llm-base': cfg.base, 'x-llm-key': cfg.key, 'x-llm-model': cfg.model },
      body: JSON.stringify(body),
      signal: signal,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || '请求失败（' + res.status + '）');
    }
    const cached = res.headers.get('X-Cache') === 'hit';
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let full = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const t = dec.decode(value, { stream: true });
      full += t;
      onChunk(t);
    }
    return { full: full, cached: cached };
  }

  async function ai(opts, onChunk) {
    if (!isNative()) return webStream('/api/ai', { q: opts.q, dir: opts.dir, trs: opts.trs, fresh: !!opts.fresh }, opts.cfg, opts.signal, onChunk);

    const key = opts.dir + '|' + opts.cfg.model + '|' + String(opts.q).toLowerCase();
    const cache = readJSON(AI_KEY);
    if (!opts.fresh && cache[key]) {
      onChunk(cache[key].v);
      return { full: cache[key].v, cached: true };
    }
    const full = await nativeStream({
      base: opts.cfg.base, apiKey: opts.cfg.key, model: opts.cfg.model,
      messages: opts.messages, signal: opts.signal, maxTokens: 900, temperature: 0.4,
    }, onChunk);
    if (full.trim().length > 40) {
      cache[key] = { v: full, t: Date.now() };
      writeJSON(AI_KEY, cache, 200);
    }
    return { full: full, cached: false };
  }

  async function chat(opts, onChunk) {
    if (!isNative()) {
      const r = await webStream('/api/chat', { q: opts.q, dir: opts.dir, trs: opts.trs, messages: opts.messages }, opts.cfg, opts.signal, onChunk);
      return r.full;
    }
    return nativeStream({
      base: opts.cfg.base, apiKey: opts.cfg.key, model: opts.cfg.model,
      messages: opts.messages, signal: opts.signal, maxTokens: 800, temperature: 0.6,
    }, onChunk);
  }

  async function clearCache() {
    if (!isNative()) {
      const r = await fetch('/api/cache/clear', { method: 'POST' });
      return r.json();
    }
    const n = Object.keys(readJSON(DICT_KEY)).length + Object.keys(readJSON(AI_KEY)).length;
    localStorage.removeItem(DICT_KEY);
    localStorage.removeItem(AI_KEY);
    return { ok: true, removed: n };
  }

  window.DictAPI = {
    isNative: isNative,
    lookup: lookup,
    suggest: suggest,
    audioURL: audioURL,
    ai: ai,
    chat: chat,
    clearCache: clearCache,
    chatURL: chatURL,
  };
})();
