/* 词条数据归一化：浏览器和 Node 共用同一份，保证两条路返回的结构一致 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DictNormalize = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
'use strict';

/* ---------------- 有道字段扁平化 ---------------- */
function flat(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(flat).join('');
  if (typeof v === 'object') {
    if (v['#text'] != null) return String(v['#text']);
    if (v.i != null) return flat(v.i);
    return '';
  }
  return '';
}
const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const POS_RE = /^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|abbr|phr|det)\.\s*/i;
function splitPos(text) {
  const m = POS_RE.exec(text);
  if (m) return { pos: m[0].trim(), def: text.slice(m[0].length).trim() };
  return { pos: '', def: text.trim() };
}

/* ---------------- 归一化有道词条 ---------------- */
function normalize(j, q, dir) {
  const out = {
    q, dir, found: false,
    word: q, pinyin: '',
    uk: '', us: '',
    trs: [], wfs: [], sentences: [], phrases: [], synos: [],
    etym: '', disc: [], examType: [], collins: 0, extraDefs: [],
  };

  if (dir === 'en2zh') {
    const w = j.ec?.word?.[0] || (Array.isArray(j.ec?.word) ? j.ec.word[0] : null);
    if (w) {
      out.found = true;
      out.word = flat(w['return-phrase']?.l?.i) || q;
      out.uk = w.ukphone || '';
      out.us = w.usphone || '';
      for (const t of w.trs || []) {
        for (const tr of t.tr || []) {
          const l = tr.l || {};
          const raw = Array.isArray(l.i) ? l.i.map(flat) : [flat(l.i)];
          for (const s of raw) {
            const line = String(s).trim();
            if (!line) continue;
            const { pos, def } = splitPos(line);
            if (def) out.trs.push({ pos: l.pos || pos, def });
          }
        }
      }
      for (const t of w.wfs || []) {
        const wf = t.wf || {};
        if (wf.name && wf.value) out.wfs.push({ name: wf.name, value: wf.value });
      }
      if (Array.isArray(j.ec.exam_type)) out.examType = j.ec.exam_type;
    }
    const pairs = j.blng_sents_part?.['sentence-pair'] || [];
    for (const p of pairs) {
      const en = stripTags(p['sentence-eng'] || p.sentence || '');
      const zh = stripTags(p['sentence-translation'] || '');
      if (en && zh) out.sentences.push({ en, zh });
    }
    for (const p of j.phrs?.phrs || []) {
      const head = flat(p.phr?.headword?.l?.i);
      const tr = flat(p.phr?.trs?.[0]?.tr?.l?.i);
      if (head && tr) out.phrases.push({ en: head, zh: tr });
    }
    for (const s of j.syno?.synos || []) {
      const sg = s.syno || {};
      const words = (sg.ws || []).map((x) => x.w).filter(Boolean);
      if (words.length) out.synos.push({ pos: sg.pos || '', words, tran: stripTags(sg.tran) });
    }
    const et = j.etym?.etyms?.zh?.[0]?.value || j.etym?.etyms?.en?.[0]?.value || '';
    out.etym = stripTags(et);
    for (const d of j.discriminate?.data?.[0]?.usages || []) {
      if (d.headword && d.usage) out.disc.push({ word: d.headword, usage: stripTags(d.usage) });
    }
    if (out.trs.length === 0 && j.simple?.word?.[0]) {
      out.found = true;
      out.uk = out.uk || j.simple.word[0].ukphone || '';
      out.us = out.us || j.simple.word[0].usphone || '';
    }
  } else {
    // 中文 -> 英文
    out.word = q;
    out.pinyin = j.simple?.word?.[0]?.phone || j.ce?.word?.[0]?.phone || '';
    for (const w of j.ce?.word || []) {
      for (const t of w.trs || []) {
        for (const tr of t.tr || []) {
          const l = tr.l || {};
          const en = stripTags(flat(l.i)).replace(/^[;；,\s]+|[;；,\s]+$/g, '');
          const zhRaw = stripTags(l['#tran'] || '');
          // 释义太长会撑爆卡片，只留前三个义项
          let zh = zhRaw;
          if (zhRaw.length > 90) {
            const parts = zhRaw.split(/[；;]/).filter(Boolean);
            zh = parts.length > 3 ? parts.slice(0, 3).join('；') + '…' : zhRaw.slice(0, 90) + '…';
          }
          if (en) out.trs.push({ pos: l.pos || '', def: en, gloss: zh });
        }
      }
    }
    for (const w of j.ce_new?.word || []) {
      for (const t of w.trs || []) {
        for (const tr of t.tr || []) {
          const line = stripTags(flat(tr.l?.i));
          if (line) out.extraDefs.push(line.length > 160 ? line.slice(0, 160) + '…' : line);
        }
      }
    }
    if (out.trs.length || out.extraDefs.length) out.found = true;

    const pairs = j.blng_sents_part?.['sentence-pair'] || [];
    for (const p of pairs) {
      const zh = stripTags(p['sentence-eng'] || p.sentence || '');
      const en = stripTags(p['sentence-translation'] || '');
      if (en && zh) out.sentences.push({ en, zh });
    }
    for (const p of j.phrs?.phrs || []) {
      const head = flat(p.phr?.headword?.l?.i);
      const tr = flat(p.phr?.trs?.[0]?.tr?.l?.i);
      if (head && tr) out.phrases.push({ en: head, zh: tr });
    }
    for (const d of j.discriminate?.data?.[0]?.usages || []) {
      if (d.headword && d.usage) out.disc.push({ word: d.headword, usage: stripTags(d.usage) });
    }
  }
  return out;
}

function guessDir(q) {
  return /[\u4e00-\u9fa5]/.test(q) ? 'zh2en' : 'en2zh';
}

return { normalize: normalize, guessDir: guessDir, flat: flat, stripTags: stripTags };
});
