'use strict';
/* 词间 · 中英词典 前端 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isZh = (s) => /[\u4e00-\u9fa5]/.test(s);

/* ---------------- 配置 ---------------- */
const DEF = { base: 'https://api.deepseek.com/v1', key: '', model: 'deepseek-chat', accent: '2', size: 'm', theme: 'auto' };
let cfg = { ...DEF };
try { cfg = { ...DEF, ...JSON.parse(localStorage.getItem('dict.cfg') || '{}') }; } catch {}
const saveCfg = () => localStorage.setItem('dict.cfg', JSON.stringify(cfg));

function isHeroTop() {
  const app = document.getElementById('app');
  const bar = document.querySelector('.topbar');
  return !!app && app.classList.contains('at-home') && !!bar && !bar.classList.contains('scrolled');
}
function syncChromeNow() {
  const dark = document.documentElement.dataset.theme === 'dark';
  if (window.DictNative) DictNative.syncChrome(dark, isHeroTop());
}

function applyLook() {
  const dark = cfg.theme === 'dark' || (cfg.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.size = cfg.size;
  syncChromeNow();
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = dark ? '#0F1114' : '#FBFAF7';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);

/* ---------------- 本地数据 ---------------- */
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let books = load('dict.books', []);
let recent = load('dict.recent', []);
let hits = load('dict.hits', {});
const saveHits = () => localStorage.setItem('dict.hits', JSON.stringify(hits));
const localDay = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
let today = load('dict.today', { d: '', n: 0 });
function bumpToday() {
  const d = localDay();
  if (today.d !== d) today = { d, n: 0 };
  today.n += 1;
  localStorage.setItem('dict.today', JSON.stringify(today));
}
const todayCount = () => (today.d === localDay() ? today.n : 0);
const saveBooks = () => localStorage.setItem('dict.books', JSON.stringify(books));
const saveRecent = () => localStorage.setItem('dict.recent', JSON.stringify(recent.slice(0, 12)));

const RANDOM = [
  'serendipity', 'resilience', 'nuance', 'thrive', 'subtle', 'inevitable', 'grasp', 'vivid',
  'linger', 'awkward', 'compromise', 'deliberate', 'reluctant', 'plausible', 'robust',
  '缘分', '讲究', '勉强', '分寸', '含蓄', '别扭', '踏实', '划算'
];

/* ---------------- 视图 ---------------- */
let curView = 'home';
let state = { q: '', data: null, aiAbort: null, exStart: 0 };
let navDepth = 0;       // 词条层级：0 表示在首页
let peek = null;        // 当前小卡 { word }
let suppressPop = false; // 主动回退历史时吞掉一次 popstate

function setView(v) {
  if (peek) closePeek(true);
  curView = v;
  for (const id of ['home', 'entry', 'book', 'settings']) $('#view-' + id).hidden = id !== v;
  $('#btnBack').hidden = v !== 'entry';
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === v));
  $('.topbar').classList.toggle('big', v === 'home');
  const app = document.getElementById('app');
  if (app) app.classList.toggle('at-home', v === 'home');
  if (v === 'home') requestAnimationFrame(renderCloud);
  requestAnimationFrame(syncChromeNow);
  window.scrollTo(0, 0);
}
function goTab(t) {
  if (curView === 'entry') history.replaceState(null, '', location.pathname);
  navDepth = 0;
  setView(t);
  if (t === 'book') renderBook();
  if (t === 'settings') fillSettings();
}

/* ---------------- 搜索建议 ---------------- */
let sugTimer = null, sugItems = [], sugSeq = 0;

function hideSug() {
  sugSeq++; // 让在途的联想请求作废
  const s = $('#suggest');
  s.hidden = true; s.innerHTML = ''; sugItems = [];
}

function showHistory() {
  const box = $('#suggest');
  if (!box) return;
  const items = recent.slice(0, 8);
  if (!items.length) {
    const picks = [...RANDOM].sort(() => Math.random() - 0.5).slice(0, 4);
    box.innerHTML = `<div class="sug-head">还没有查过词 · 试试这些` +
      `<button class="linkbtn" id="clearHist" hidden>清空</button></div>` +
      picks.map((w) => `<button class="sug sug-hit" data-q="${esc(w)}"><span class="sug-word">${esc(w)}</span></button>`).join('');
  } else {
    box.innerHTML = `<div class="sug-head">最近查过<button class="linkbtn" id="clearHist">清空</button></div>` +
      items.map((q) => `<button class="sug sug-hit" data-q="${esc(q)}"><span class="sug-word">${esc(q)}</span></button>`).join('');
  }
  box.hidden = false;
  $$('.sug-hit', box).forEach((b) => b.addEventListener('click', () => lookup(b.dataset.q)));
  const c = $('#clearHist', box);
  if (c) c.addEventListener('click', (e) => {
    e.stopPropagation();
    recent = [];
    saveRecent();
    hideSug();
  });
}

async function fetchSuggest(v, my) {
  try {
    const j = await DictAPI.suggest(v);
    if (my !== sugSeq || curView === 'entry') return; // 已经查词了，别再弹出来盖住词条
    if (!$('#q').value.trim() || !j.entries?.length) return hideSug();
    sugItems = j.entries;
    const box = $('#suggest');
    box.innerHTML = j.entries.map((e, i) =>
      `<button class="sug" data-i="${i}"><span class="sug-word">${esc(e.entry)}</span><span class="sug-exp">${esc(e.explain)}</span></button>`
    ).join('');
    box.hidden = false;
    $$('.sug', box).forEach((b) => b.addEventListener('click', () => lookup(sugItems[+b.dataset.i].entry)));
  } catch { hideSug(); }
}

$('#q').addEventListener('input', (e) => {
  const v = e.target.value.trim();
  $('#btnClear').hidden = !v;
  clearTimeout(sugTimer);
  if (!v) {
    if (document.activeElement === $('#q') && curView === 'home') return showHistory();
    return hideSug();
  }
  const my = ++sugSeq;
  sugTimer = setTimeout(() => fetchSuggest(v, my), 180);
});
$('#q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); const v = $('#q').value.trim(); if (v) lookup(v); }
  if (e.key === 'Escape') { $('#q').blur(); hideSug(); }
});
$('#q').addEventListener('focus', () => {
  if (curView !== 'home' || $('#q').value.trim()) return;
  showHistory();
});
$('#q').addEventListener('blur', () => setTimeout(hideSug, 160));
$('#btnClear').addEventListener('click', () => { $('#q').value = ''; $('#btnClear').hidden = true; $('#q').focus(); hideSug(); });
$('#btnBack').addEventListener('click', () => history.back());
let chromeTimer = null;
window.addEventListener('scroll', () => {
  const bar = $('#searchbox').closest('.topbar');
  const was = bar.classList.contains('scrolled');
  const now = scrollY > 6;
  bar.classList.toggle('scrolled', now);
  if (was !== now) {
    clearTimeout(chromeTimer);
    chromeTimer = setTimeout(syncChromeNow, 120);
  }
}, { passive: true });

/* ---------------- 发音 ---------------- */
const audioEl = new Audio();
audioEl.preload = 'none';
function play(w, type) {
  try {
    audioEl.pause();
    audioEl.src = DictAPI.audioURL(w, type);
    audioEl.play().catch(() => {});
  } catch {}
}

/* ---------------- 查词主流程 ---------------- */
async function lookup(q, opts = {}) {
  q = String(q || '').trim();
  if (!q) return;
  $('#q').value = q;
  $('#btnClear').hidden = false;
  hideSug();
  $('#q').blur();
  if (opts.replace) history.replaceState({ q }, '', '#w=' + encodeURIComponent(q));
  else if (!opts.noPush) {
    history.pushState({ q }, '', '#w=' + encodeURIComponent(q));
    navDepth += 1;
  }

  if (state.aiAbort) { state.aiAbort.abort(); state.aiAbort = null; }
  if (state.chatAbort) { state.chatAbort.abort(); state.chatAbort = null; }
  state = { q, data: null, aiAbort: null, exStart: 0, chat: [], asking: false, chatAbort: null };
  setView('entry');
  renderSkeleton(q);

  // 从历史回退回来时不再重复计数
  if (!opts.fromHistory) {
    recent = [q, ...recent.filter((x) => x !== q)].slice(0, 12);
    saveRecent();
    hits[q] = (hits[q] || 0) + 1;
    saveHits();
    bumpToday();
  }

  const dir = isZh(q) ? 'zh2en' : 'en2zh';
  let data = null;
  try {
    data = await DictAPI.lookup(q, dir, !!opts.fresh);
  } catch (e) {
    data = { ok: false, error: '查询失败：' + e.message, dir, q, trs: [], sentences: [], phrases: [], synos: [], wfs: [], disc: [], found: false };
  }
  if (state.q !== q) return;
  state.data = data;
  renderEntry(data);
  streamAI(q, dir, data.trs || []);
}

/* ---------------- 骨架 ---------------- */
function renderSkeleton(q) {
  const v = $('#view-entry');
  v.innerHTML = `
  <div class="entry-head">
    <div class="wordline"><h1 class="headword ${isZh(q) ? 'zh' : ''}">${esc(q)}</h1></div>
    <div class="phonrow"><div class="sk" style="width:96px;height:24px;border-radius:9px"></div><div class="sk" style="width:80px;height:24px;border-radius:9px"></div></div>
  </div>
  <div class="sec"><div class="sec-title">释义</div>
    <div class="sk" style="width:92%;margin-bottom:9px"></div>
    <div class="sk" style="width:74%;margin-bottom:9px"></div>
    <div class="sk" style="width:58%"></div>
  </div>
  <div class="sec"><div class="sec-title">例句</div>
    <div class="sk" style="width:88%;margin-bottom:9px"></div>
    <div class="sk" style="width:64%"></div>
  </div>
  <div id="aiMount"></div>`;
}

/* ---------------- 词条渲染 ---------------- */
const playIcon = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';

function renderEntry(d) {
  const q = d.word || d.q || state.q;
  const zh2en = d.dir === 'zh2en';
  const v = $('#view-entry');

  /* 头部 */
  const phons = [];
  if (zh2en) {
    if (d.pinyin) phons.push(`<button class="phon" data-play="${esc(q)}" data-type="1"><span class="flag">拼</span><span>${esc(d.pinyin)}</span></button>`);
  } else {
    const ukBtn = d.uk ? `<button class="phon" data-play="${esc(q)}" data-type="1"><span class="flag">英</span><span>${esc(d.uk)}</span>${playIcon}</button>` : '';
    const usBtn = d.us ? `<button class="phon" data-play="${esc(q)}" data-type="2"><span class="flag">美</span><span>${esc(d.us)}</span>${playIcon}</button>` : '';
    if (cfg.accent === '1') { if (ukBtn) phons.push(ukBtn); if (usBtn) phons.push(usBtn); }
    else { if (usBtn) phons.push(usBtn); if (ukBtn) phons.push(ukBtn); }
  }

  const tags = [];
  if (d.collins) tags.push(`<span class="tag">柯林斯 ${'★'.repeat(Math.min(5, d.collins))}</span>`);
  for (const t of (d.examType || []).slice(0, 4)) tags.push(`<span class="tag exam">${esc(t)}</span>`);

  const booked = books.some((b) => b.q.toLowerCase() === q.toLowerCase());
  let html = `
  <div class="entry-head">
    <div class="wordline">
      <h1 class="headword ${zh2en ? 'zh' : ''}">${esc(q)}</h1>
      <button class="bookbtn ${booked ? 'on' : ''}" id="btnBook" aria-label="收藏">
        <svg viewBox="0 0 24 24" width="21" height="21"><path d="M6 4h11a1 1 0 011 1v15l-6.5-4L5 20V5a1 1 0 011-1z" fill="${booked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
      </button>
    </div>
    ${phons.length ? `<div class="phonrow">${phons.join('')}</div>` : ''}
    ${tags.length ? `<div class="tagrow">${tags.join('')}</div>` : ''}
  </div>`;

  /* 释义 */
  if (d.trs?.length) {
    if (zh2en) {
      html += `<div class="sec"><div class="sec-title">英文对应</div><div class="defs">${
        d.trs.slice(0, 8).map((t) => `<div class="def">
          ${t.pos ? `<span class="pos">${esc(t.pos)}</span>` : '<span class="pos">·</span>'}
          <div style="min-width:0">
            <div class="def-txt" style="font-family:var(--serif);font-weight:600;color:var(--accent-ink);letter-spacing:-.3px">${esc(t.def)}</div>
            ${t.gloss ? `<div class="def-gloss">${esc(t.gloss)}</div>` : ''}
          </div></div>`).join('')
      }</div></div>`;
      if (d.extraDefs?.length) {
        html += `<div class="sec"><div class="sec-title">辞典释义</div><div class="paras">${
          d.extraDefs.slice(0, 4).map((x) => `<p>${esc(x)}</p>`).join('')}</div></div>`;
      }
    } else {
      html += `<div class="sec"><div class="sec-title">释义</div><div class="defs">${
        d.trs.map((t) => `<div class="def">${t.pos ? `<span class="pos">${esc(t.pos)}</span>` : '<span class="pos">·</span>'}<span class="def-txt">${esc(t.def)}</span></div>`).join('')
      }</div></div>`;
    }
  } else if (!d.found) {
    html += `<div class="sec"><div class="sec-title">释义</div>
      <p class="paras" style="color:var(--ink2)">词典里没直接查到${d.error ? '（' + esc(d.error) + '）' : ''}，先看看下面的 AI 精讲。</p></div>`;
  }

  /* 词形变化 */
  if (d.wfs?.length) {
    html += `<div class="sec"><div class="sec-title">词形</div><div class="wfs">${
      d.wfs.map((w) => `<span class="wf"><b>${esc(w.name)}</b><span class="v">${esc(w.value)}</span></span>`).join('')
    }</div></div>`;
  }

  /* 例句 */
  if (d.sentences?.length) {
    html += `<div class="sec" id="exSec"><div class="sec-title">例句</div><div class="exs" id="exBox"></div>
      ${d.sentences.length > 3 ? '<button class="morebtn" id="exMore">换一批 →</button>' : ''}</div>`;
  }

  /* AI 精讲 + 追问，放在例句之后，滚一两下就能看见 */
  html += `<div id="aiMount"></div><div id="askMount"></div>`;

  /* 短语 */
  if (d.phrases?.length) {
    html += `<div class="sec"><div class="sec-title">常用搭配</div>${
      d.phrases.slice(0, 8).map((p) => `<div class="phrase"><span class="p-l">${esc(p.en)}</span><span class="p-r">${esc(p.zh)}</span></div>`).join('')
    }</div>`;
  }

  /* 同近义 */
  if (d.synos?.length) {
    const words = [...new Set(d.synos.flatMap((s) => s.words))].slice(0, 10);
    html += `<div class="sec"><div class="sec-title">同近义词</div><div class="chips">${
      words.map((w) => `<button class="chip syn" data-q="${esc(w)}">${esc(w)}</button>`).join('')
    }</div></div>`;
  }

  /* 辨析 */
  if (d.disc?.length) {
    html += `<div class="sec"><div class="sec-title">词典辨析</div><div class="disc">${
      d.disc.slice(0, 6).map((x) => `<div class="disc-item"><b>${esc(x.word)}</b>　${esc(x.usage)}</div>`).join('')
    }</div></div>`;
  }

  /* 词源 */
  if (d.etym) {
    html += `<div class="sec"><div class="sec-title">词源</div><div class="paras"><p>${esc(d.etym)}</p></div></div>`;
  }

  v.innerHTML = html;

  /* 绑定 */
  $$('.phon[data-play]', v).forEach((b) => b.addEventListener('click', () => play(b.dataset.play, b.dataset.type)));
  $$('.chip.syn', v).forEach((b) => b.addEventListener('click', () => lookup(b.dataset.q)));
  const bb = $('#btnBook', v);
  if (bb) bb.addEventListener('click', () => toggleBook(q, d, bb));
  if ($('#exBox', v)) renderExamples();
  const em = $('#exMore', v);
  if (em) em.addEventListener('click', () => { state.exStart = (state.exStart + 3) % Math.max(3, d.sentences.length); renderExamples(); });
  enhanceWords(v);
  renderAsk(d);
}

function renderExamples() {
  const d = state.data;
  if (!d?.sentences?.length) return;
  const box = $('#exBox');
  if (!box) return;
  const n = d.sentences.length;
  const start = state.exStart % n;
  const list = [];
  for (let i = 0; i < Math.min(3, n); i++) list.push(d.sentences[(start + i) % n]);
  const q = (d.word || state.q).toLowerCase();
  const mark = (line) => esc(line).replace(new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[a-z]{0,3})', 'gi'), '<em>$1</em>');
  box.innerHTML = list.map((s) => `<div class="ex"><div class="en">${mark(s.en)}</div><div class="zh">${esc(s.zh)}</div></div>`).join('');
  enhanceWords(box);
}

/* ---------------- 点词出小卡 ---------------- */
const WORD_RE = /[A-Za-z][A-Za-z'’\-]{1,30}/g;
const NO_WRAP = '.w,.headword,.tag,.chip,button,a,svg,script,style,.ai-label,.pos,.peek';

function enhanceWords(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!/[A-Za-z]{2}/.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
      const p = n.parentElement;
      if (!p || p.closest(NO_WRAP)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    WORD_RE.lastIndex = 0;
    let m;
    while ((m = WORD_RE.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const sp = document.createElement('span');
      sp.className = 'w';
      sp.setAttribute('role', 'button');
      sp.dataset.w = m[0];
      sp.textContent = m[0];
      frag.appendChild(sp);
      last = m.index + m[0].length;
    }
    if (!last) continue;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}

const peekEl = () => document.getElementById('peek');

function closePeek(fromHistory) {
  const el = peekEl();
  if (el) el.remove();
  const pushed = !!peek;
  peek = null;
  if (!fromHistory && pushed) { suppressPop = true; history.back(); }
}

function peekShell(word) {
  const old = peekEl();
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'peek';
  el.id = 'peek';
  el.innerHTML = `
    <button class="peek-x" aria-label="关闭">
      <svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
    </button>
    <div class="peek-body">
      <div class="peek-word">${esc(word)}</div>
      <div class="peek-phon"><span class="sk" style="display:inline-block;width:110px;height:11px"></span></div>
      <div class="peek-def"><span class="sk" style="display:inline-block;width:78%;height:11px;margin-top:9px"></span></div>
      <div class="peek-go"><span>查这个词</span><span class="arr">→</span></div>
    </div>`;
  document.body.appendChild(el);
  el.querySelector('.peek-x').addEventListener('click', (e) => { e.stopPropagation(); closePeek(); });
  el.querySelector('.peek-body').addEventListener('click', () => {
    const w = peek && peek.word;
    if (!w) return;
    closePeek(true);
    lookup(w, { replace: true });
  });
}

function peekFill(j) {
  const el = peekEl();
  if (!el) return;
  const phon = [];
  if (j.uk) phon.push(`英 /${esc(j.uk)}/`);
  if (j.us && j.us !== j.uk) phon.push(`美 /${esc(j.us)}/`);
  const trs = j.trs || [];
  // 第一条释义很长时就只显示它，避免小卡被撑高
  const show = trs.length > 1 && (trs[0].def || '').length < 40 ? trs.slice(0, 2) : trs.slice(0, 1);
  const defs = show.map((t) =>
    `<div class="peek-line">${t.pos ? `<span class="pos">${esc(t.pos)}</span>` : ''}<span>${esc(t.def)}</span></div>`
  ).join('');
  el.querySelector('.peek-phon').innerHTML = phon.length ? phon.join('　') : '<span class="peek-none">暂无音标</span>';
  el.querySelector('.peek-def').innerHTML = defs || '<div class="peek-none">词典里没有这个词条，仍然可以让 AI 讲一下。</div>';
}

async function openPeek(word) {
  word = String(word || '').trim();
  if (!word) return;
  // 点到的就是当前词条本身：回到顶部比弹卡更有用
  const cur = String(state.data?.word || '').toLowerCase();
  if (cur && cur === word.toLowerCase()) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  const same = peek && peek.word === word;
  if (!peek) history.pushState({ peek: 1 }, '');
  peek = { word };
  if (!same) peekShell(word);
  try {
    const j = await fetch('/api/dict?q=' + encodeURIComponent(word) + '&dir=en2zh').then((r) => r.json());
    if (!peek || peek.word !== word) return;
    peekFill(j);
  } catch {
    if (peek && peek.word === word) peekFill({ found: false, trs: [] });
  }
}

/* ---------------- 收藏 ---------------- */
function briefOf(d) {
  const t = d?.trs?.[0];
  if (!t) return '';
  return (t.pos ? t.pos + ' ' : '') + (t.def || '');
}
function toggleBook(q, d, btn) {
  const i = books.findIndex((b) => b.q.toLowerCase() === q.toLowerCase());
  if (i >= 0) { books.splice(i, 1); btn.classList.remove('on'); btn.querySelector('path').setAttribute('fill', 'none'); }
  else {
    books.unshift({ q, dir: d?.dir || (isZh(q) ? 'zh2en' : 'en2zh'), brief: briefOf(d), ts: Date.now() });
    btn.classList.add('on'); btn.querySelector('path').setAttribute('fill', 'currentColor');
  }
  saveBooks();
  renderHome();
}

/* ---------------- AI 精讲 ---------------- */
const LABELS = { '人话': '一句话说清', '语域': '语域', '选词': '选哪个词', '辨析': '易混词', '易错': '别这样说', '记忆': '记住它' };

function aiCard() {
  const el = document.createElement('div');
  el.className = 'ai';
  el.innerHTML = `<div class="ai-inner">
    <div class="ai-head">
      <span class="spark"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z" fill="currentColor"/></svg></span>
      <span class="t">AI 精讲</span>
      <button class="badge" id="aiBadge" title="点一下重新生成">生成中</button>
    </div>
    <div class="ai-body" id="aiBody">
      <div class="sk" style="width:90%;height:11px;margin-bottom:9px"></div>
      <div class="sk" style="width:73%;height:11px;margin-bottom:9px"></div>
      <div class="sk" style="width:52%;height:11px"></div>
    </div></div>`;
  return el;
}

function parseAI(text) {
  const secs = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    // 宽容一点：模型可能给标题加粗，也可能把正文写在标题同一行
    const probe = line.replace(/[*#`]/g, '').trim();
    const m = /^[\[【]([^\]】]{1,12})[\]】]\s*(.*)$/.exec(probe);
    if (m) {
      cur = { key: m[1].trim(), lines: [] };
      if (m[2].trim()) cur.lines.push(m[2].trim());
      secs.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return secs.filter((s) => s.lines.some((l) => l.trim()));
}

function pairSplit(line) {
  const m = /^(.{1,26}?)\s*(?:——|—|--| – | - )\s*(.+)$/.exec(line);
  return m ? [m[1].trim(), m[2].trim()] : null;
}

function renderAI(text) {
  const body = $('#aiBody');
  if (!body) return;
  const secs = parseAI(text);
  if (!secs.length) {
    body.innerHTML = `<p class="ai-p">${esc(text.replace(/[*#]/g, '').trim()).replace(/\n/g, '<br>') || '…'}</p>`;
    return;
  }
  body.innerHTML = secs.map((s) => {
    const label = LABELS[s.key] || s.key;
    const lines = s.lines.map((l) => l.trim()).filter(Boolean);
    const inner = lines.map((line) => {
      const clean = line.replace(/\*\*/g, '').replace(/^[-•]\s*/, '');
      if (s.key === '易错' && /[✗×]/.test(clean) && /[→➜]/.test(clean)) {
        const at = clean.search(/[→➜]/);
        return `<p class="ai-p"><span class="ai-wrong">${esc(clean.slice(0, at).trim())}</span><br><span class="ai-right">${esc(clean.slice(at + 1).trim())}</span></p>`;
      }
      const pr = pairSplit(clean);
      if (pr && s.key !== '人话') return `<p class="ai-pair"><span class="k">${esc(pr[0])}</span><span class="v">${esc(pr[1])}</span></p>`;
      return `<p class="ai-p">${esc(clean)}</p>`;
    }).join('');
    return `<div class="ai-sec"><div class="ai-label">${esc(label)}</div>${inner}</div>`;
  }).join('');
}

async function streamAI(q, dir, trs, fresh) {
  const mount = $('#aiMount');
  if (!mount) return;
  if (!cfg.key) {
    mount.innerHTML = `<div class="ai"><div class="ai-inner">
      <div class="ai-head"><span class="spark">✦</span><span class="t">AI 精讲</span></div>
      <p class="ai-p">还没配置模型接口。去<button class="linkbtn" id="toCfg">设置</button>里填上接口地址和 API Key，这里就会长出人话解释、易混词辨析和易错提醒。</p>
    </div></div>`;
    const b = $('#toCfg', mount);
    if (b) b.addEventListener('click', () => goTab('settings'));
    return;
  }

  if (state.aiAbort) { state.aiAbort.abort(); state.aiAbort = null; }
  const card = aiCard();
  mount.innerHTML = '';
  mount.appendChild(card);

  const ac = new AbortController();
  state.aiAbort = ac;
  let text = '';
  let pending = false;
  let cacheHit = false;

  const flush = () => {
    pending = false;
    if (state.aiAbort !== ac) return; // 已被新的请求顶掉
    renderAI(text);
  };

  const badge = $('#aiBadge');
  if (badge) badge.addEventListener('click', () => {
    if (badge.dataset.done !== '1' || state.q !== q) return;
    streamAI(q, dir, trs, true);
  });

  try {
    const out = await DictAPI.ai({
      q: q,
      dir: dir,
      trs: trs,
      fresh: !!fresh,
      cfg: cfg,
      // 安卓版不经过服务端，提示词要在本地拼好
      messages: DictAPI.isNative() ? DictPrompts.buildMessages(q, dir, trs || []) : null,
      signal: ac.signal,
    }, (chunk) => {
      text += chunk;
      if (!pending) { pending = true; requestAnimationFrame(flush); }
    });
    flush();
    cacheHit = !!(out && out.cached);
    const b = $('#aiBadge');
    if (b) { b.dataset.done = '1'; b.textContent = cacheHit ? '已缓存' : 'AI 生成'; }
    enhanceWords($('#aiBody'));
  } catch (e) {
    if (e.name === 'AbortError') return;
    const body = $('#aiBody');
    if (body && !text) body.innerHTML = `<p class="ai-p" style="color:var(--warm)">${esc(e.message)}</p>`;
    const b = $('#aiBadge');
    if (b) b.textContent = '失败';
  }
}

/* ---------------- 首页 / 生词本 ---------------- */
/* ---------------- 追问对话 ---------------- */
function renderAsk(d) {
  const mount = $('#askMount');
  if (!mount) return;
  const syn = ((d?.synos?.[0]?.words || [])[0] || '').split(/[\s,/;]+/)[0];
  const chips = ['怎么用？', '再造两个句子', syn ? `和 ${syn} 有什么区别？` : '有没有近义词？', '中国人常犯什么错'];
  mount.innerHTML = `
    <div class="ask">
      <div class="ask-head"><span class="ask-t">追问</span><span class="ask-hint">这个词还有哪里没看懂</span></div>
      <div class="ask-log" id="askLog"></div>
      <div class="ask-chips" id="askChips">${chips.map((c) => `<button class="ask-chip">${esc(c)}</button>`).join('')}</div>
      <div class="ask-row">
        <input id="askInput" type="text" placeholder="问点什么…" enterkeyhint="send" autocomplete="off" spellcheck="false">
        <button id="askSend" class="ask-send" aria-label="发送">
          <svg viewBox="0 0 24 24" width="17" height="17"><path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </div>`;
  $$('.ask-chip', mount).forEach((b) => b.addEventListener('click', () => askSend(b.textContent)));
  $('#askSend', mount).addEventListener('click', (e) => { e.preventDefault(); askSend($('#askInput', mount).value); });
  $('#askInput', mount).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); askSend(e.target.value); }
  });
}

function appendMsg(role, text) {
  const log = $('#askLog');
  if (!log) return null;
  const row = document.createElement('div');
  row.className = 'msg ' + role;
  const b = document.createElement('div');
  b.className = 'bubble';
  b.textContent = text;
  row.appendChild(b);
  log.appendChild(row);
  try { row.scrollIntoView({ block: 'nearest' }); } catch {}
  return b;
}

async function askSend(text) {
  text = String(text || '').trim();
  if (!text || state.asking) return;
  const input = $('#askInput');
  if (input) input.value = '';

  if (!cfg.key) {
    appendMsg('them', '还没配置模型接口。去设置里填上接口地址和 API Key，就能在这里追问了。');
    return;
  }

  state.asking = true;
  const chips = $('#askChips');
  if (chips) chips.remove();
  state.chat.push({ role: 'user', content: text });
  appendMsg('user', text);
  const bubble = appendMsg('them', '');
  bubble.classList.add('streaming');

  const ac = new AbortController();
  state.chatAbort = ac;
  let full = '';
  try {
    full = await DictAPI.chat({
      q: state.q,
      dir: state.data?.dir,
      trs: state.data?.trs,
      cfg: cfg,
      messages: DictAPI.isNative()
        ? DictPrompts.buildChatMessages(state.q, state.data?.dir, state.data?.trs || [], state.chat)
        : state.chat,
      signal: ac.signal,
    }, (chunk) => {
      full += chunk;
      bubble.textContent = full;
    });
    if (full.trim()) state.chat.push({ role: 'assistant', content: full });
    enhanceWords(bubble);
  } catch (e) {
    if (e.name === 'AbortError') return;
    bubble.textContent = '出错了：' + e.message;
    bubble.classList.add('err');
  } finally {
    bubble.classList.remove('streaming');
    state.asking = false;
  }
}

/* ---------------- 词云 ---------------- */
let recOffset = 0;

const unitW = (t) => {
  let u = 0;
  for (const ch of t) u += /[\u4e00-\u9fa5]/.test(ch) ? 1 : 0.58;
  return u || 1;
};
const fitFs = (t, max, limit) => Math.max(10, Math.min(max, limit / unitW(t)));

function cloudData() {
  const counts = new Map();
  for (const b of books) counts.set(b.q, (counts.get(b.q) || 0) + 2);
  for (const q of recent) counts.set(q, (counts.get(q) || 0) + 1);
  for (const [k, v] of Object.entries(hits)) counts.set(k, (counts.get(k) || 0) + v);
  const own = [...counts.entries()]
    .map(([w, c]) => ({ w, c, own: true }))
    .sort((a, b) => b.c - a.c)
    .slice(0, 11);
  const out = [...own];
  if (own.length < 9) {
    const have = new Set(own.map((x) => x.w));
    for (let i = 0; i < RANDOM.length && out.length < 9; i++) {
      const w = RANDOM[(i + recOffset) % RANDOM.length];
      if (have.has(w)) continue;
      have.add(w);
      out.push({ w, c: 0, own: false });
    }
  }
  return out;
}

function renderCloud() {
  const el = $('#cloud');
  if (!el) return;
  const W = el.clientWidth || 320;
  const H = window.innerWidth >= 840 ? 440 : 296;
  el.style.height = H + 'px';
  const list = cloudData();
  if (!list.length) { el.innerHTML = ''; return; }

  const cx = W / 2;
  const cy = H / 2;
  const nodes = [];
  const clampX = (x, half) => Math.min(Math.max(x, half + 4), W - half - 4);
  const dims = (n) => ({ w: unitW(n.w) * n.fs + 12, h: n.fs + 10 });

  // 太长的词放进来会横跨整张卡，直接不显示
  const usable = list.filter((it) => unitW(it.w) * 10 + 12 <= W * 0.62);
  const center = usable[0] || list[0];
  nodes.push({ ...center, x: cx, y: cy, fs: fitFs(center.w, 31, W * 0.56), ring: 0 });

  const rest = usable.slice(1);
  const inner = rest.slice(0, 4);
  const outer = rest.slice(4, 9);

  inner.forEach((it, i) => {
    const a = ((-90 + i * (360 / inner.length) + 12) * Math.PI) / 180;
    const r = Math.min(W, H) * 0.27;
    const fs = fitFs(it.w, 17, W * 0.3);
    const half = (unitW(it.w) * fs) / 2;
    nodes.push({ ...it, x: clampX(cx + Math.cos(a) * r, half), y: cy + Math.sin(a) * r, fs, ring: 1 });
  });

  outer.forEach((it, i) => {
    const a = ((-60 + i * (360 / outer.length) + (i % 2 ? 7 : -7)) * Math.PI) / 180;
    const r = Math.min(W, H) * 0.45;
    const fs = fitFs(it.w, 12.5, W * 0.22);
    const half = (unitW(it.w) * fs) / 2;
    nodes.push({ ...it, x: clampX(cx + Math.cos(a) * r, half), y: cy + Math.sin(a) * r, fs, ring: 2 });
  });

  // 迭代把重叠的节点推开，中心词钉住不动
  for (let it = 0; it < 260; it++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const da = dims(a), db = dims(b);
        const ox = (da.w + db.w) / 2 - Math.abs(b.x - a.x);
        const oy = (da.h + db.h) / 2 - Math.abs(b.y - a.y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        if (ox < oy) {
          const dir = b.x >= a.x ? 1 : -1;
          const push = (ox / 2 + 0.4) * dir;
          if (i === 0) b.x += push; else { a.x -= push; b.x += push; }
        } else {
          const dir = b.y >= a.y ? 1 : -1;
          const push = (oy / 2 + 0.4) * dir;
          if (i === 0) b.y += push; else { a.y -= push; b.y += push; }
        }
      }
    }
    for (const n of nodes) {
      const d = dims(n);
      n.x = Math.min(Math.max(n.x, d.w / 2 + 2), W - d.w / 2 - 2);
      n.y = Math.min(Math.max(n.y, d.h / 2 + 2), H - d.h / 2 - 2);
    }
    if (!moved) break;
  }

  const innerNodes = nodes.filter((n) => n.ring === 1);
  const ln = (a, b) => `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"/>`;
  let svg = innerNodes.map((n) => ln(nodes[0], n)).join('');
  svg += nodes.filter((n) => n.ring === 2).map((n) => {
    const near = innerNodes.reduce((best, c) =>
      !best || Math.hypot(c.x - n.x, c.y - n.y) < Math.hypot(best.x - n.x, best.y - n.y) ? c : best, null);
    return ln(n, near || nodes[0]);
  }).join('');

  el.innerHTML =
    `<svg class="cloud-lines" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${svg}</svg>` +
    nodes.map((n) =>
      `<button class="cloud-node r${n.ring}${n.own ? '' : ' rec'}" style="left:${n.x.toFixed(1)}px;top:${n.y.toFixed(1)}px;font-size:${n.fs.toFixed(1)}px" data-q="${esc(n.w)}">${esc(n.w)}</button>`
    ).join('');

  $$('.cloud-node', el).forEach((b) => b.addEventListener('click', () => lookup(b.dataset.q)));

  const ownCount = list.filter((x) => x.own).length;
  const note = $('#cloudNote');
  if (note) note.textContent = ownCount ? '字号越大，说明你查得越多' : '还没有记录 · 先点几个词试试';

  const st = $('#cloudStats');
  if (st) {
    st.innerHTML = [
      [Object.keys(hits).length, '查过'],
      [books.length, '收藏'],
      [todayCount(), '今天'],
    ].map(([n, t]) => `<div class="stat"><b>${n}</b><span>${t}</span></div>`).join('');
  }
}

function renderHome() {
  renderCloud();

  const rb = $('#recentBlock');
  if (rb) {
    rb.hidden = !recent.length;
    if (recent.length) {
      const rc = $('#recentChips');
      rc.innerHTML = recent.slice(0, 10).map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('');
      $$('.chip', rc).forEach((b) => b.addEventListener('click', () => lookup(b.dataset.q)));
    }
  }

  const bs = $('#bookSnippetWrap');
  if (books.length) {
    bs.hidden = false;
    const limit = window.innerWidth >= 840 ? 8 : 3;
    $('#bookSnippet').innerHTML = books.slice(0, limit).map(miniHTML).join('');
    $$('.mini', $('#bookSnippet')).forEach(bindMini);
  } else bs.hidden = true;
}

function miniHTML(b) {
  return `<div class="mini" data-q="${esc(b.q)}">
    <div class="m-l"><div class="m-w">${esc(b.q)}</div><div class="m-d">${esc(b.brief || '')}</div></div>
    <button class="m-x" data-del="${esc(b.q)}" aria-label="删除">
      <svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
    </button></div>`;
}
function bindMini(el) {
  el.querySelector('.m-l').addEventListener('click', () => lookup(el.dataset.q));
  const del = el.querySelector('[data-del]');
  if (del) del.addEventListener('click', (e) => {
    e.stopPropagation();
    books = books.filter((b) => b.q !== del.dataset.del);
    saveBooks(); renderBook(); renderHome();
  });
}

function renderBook() {
  const list = $('#bookList'), empty = $('#bookEmpty'), cnt = $('#bookCount');
  cnt.textContent = books.length ? books.length + ' 个词' : '';
  if (!books.length) { list.innerHTML = ''; empty.hidden = false; return; }
  empty.hidden = true;
  list.innerHTML = books.map(miniHTML).join('');
  $$('.mini', list).forEach(bindMini);
}

function rollRandom() {
  const pick = [...RANDOM].sort(() => Math.random() - 0.5).slice(0, 4);
  const box = $('#randomWords');
  box.innerHTML = pick.map((w) => `<button class="chip" data-q="${esc(w)}">${esc(w)}</button>`).join('');
  $$('.chip', box).forEach((b) => b.addEventListener('click', () => lookup(b.dataset.q)));
}

/* ---------------- 设置 ---------------- */
function fillSettings() {
  $('#cfgBase').value = cfg.base;
  $('#cfgKey').value = cfg.key;
  $('#cfgModel').value = cfg.model;
  $$('#segAccent button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.accent));
  $$('#segSize button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.size));
  $$('#segTheme button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.theme));
  $('#cfgStatus').textContent = '';
}

$('#saveCfg').addEventListener('click', () => {
  cfg.base = $('#cfgBase').value.trim() || DEF.base;
  cfg.key = $('#cfgKey').value.trim();
  cfg.model = $('#cfgModel').value.trim() || DEF.model;
  saveCfg();
  $('#cfgStatus').textContent = '已保存 ✓';
  setTimeout(() => { $('#cfgStatus').textContent = ''; }, 2200);
});
$('#toggleKey').addEventListener('click', () => {
  const i = $('#cfgKey');
  const show = i.type === 'password';
  i.type = show ? 'text' : 'password';
  $('#toggleKey').textContent = show ? '隐藏' : '显示';
});
function bindSeg(id, key, after) {
  $$('#' + id + ' button').forEach((b) => b.addEventListener('click', () => {
    cfg[key] = b.dataset.v; saveCfg();
    $$('#' + id + ' button').forEach((x) => x.classList.toggle('on', x === b));
    if (after) after();
  }));
}
bindSeg('segAccent', 'accent');
bindSeg('segSize', 'size', applyLook);
bindSeg('segTheme', 'theme', applyLook);

$('#clearCache').addEventListener('click', async () => {
  const b = $('#clearCache');
  b.textContent = '清理中…';
  try {
    const j = await DictAPI.clearCache();
    b.textContent = `已清理 ${j.removed || 0} 条`;
  } catch { b.textContent = '清理失败'; }
  setTimeout(() => { b.textContent = '清空本地缓存'; }, 2400);
});

/* ---------------- 事件绑定 ---------------- */
$$('#tabbar button').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.tab)));
$('#rollCloud').addEventListener('click', () => { recOffset += 3; renderCloud(); });
$('#clearRecent').addEventListener('click', () => {
  recent = [];
  saveRecent();
  renderHome();
});
$('#rollWords').addEventListener('click', rollRandom);
$('#goBook').addEventListener('click', () => goTab('book'));
$('#exportBook').addEventListener('click', () => {
  if (!books.length) return;
  const txt = books.map((b) => `${b.q}\t${b.brief || ''}`).join('\n');
  const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'words-' + new Date().toISOString().slice(0, 10) + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

window.addEventListener('popstate', (e) => {
  if (suppressPop) { suppressPop = false; return; }
  if (peek) { closePeek(true); return; }
  const st = e.state;
  if (st && st.q) {
    navDepth = Math.max(0, navDepth - 1);
    lookup(st.q, { noPush: true, fromHistory: true });
    return;
  }
  navDepth = 0;
  setView('home');
});

document.addEventListener('click', (e) => {
  const w = e.target.closest('.w');
  if (w && w.dataset.w) { openPeek(w.dataset.w); return; }
  if (!e.target.closest('.searchbox') && !e.target.closest('#suggest')) hideSug();
  if (peek && !e.target.closest('.peek')) closePeek();
});

/* ---------------- 安卓返回键 ---------------- */
function handleHardwareBack() {
  if (peek) return closePeek(true);            // 先收小卡
  if (navDepth > 0) { history.back(); return; } // 再一级一级退回上一个词
  if (curView !== 'home') return goTab('home'); // 生词本 / 设置退回首页
  DictNative.exitApp();                        // 已经在首页才退出
}

/* ---------------- 启动 ---------------- */
let resizeT = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { if (curView === 'home') renderCloud(); }, 180);
});

if (window.DictNative) DictNative.onBack(handleHardwareBack);

applyLook();
renderHome();
rollRandom();
renderBook();
fillSettings();
setView('home');
