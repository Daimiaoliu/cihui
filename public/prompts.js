/* 提示词：网页版和安卓版共用，保证两边给模型的指令完全一致 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DictPrompts = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
'use strict';

function buildMessages(q, dir, trs) {
  const known = trs.slice(0, 6).map((t) => (t.pos ? t.pos + ' ' : '') + t.def).join('；');
  const sys = [
    '你是一位面向中国学习者的英汉词典编纂者兼英语教学专家。用户给你一个词条，你写一段"精讲"。',
    '',
    '严格按下面格式输出纯文本。不要开场白、结语、Markdown 代码块、井号、星号：',
    '',
    '[人话]',
    '一到两句中文，说清这个词到底是什么、母语者在什么场合用它。口语化，不要复述词典释义。',
    '',
    '[语域]',
    '2 到 4 个标签加一句说明，例如「偏正式 | 技术用语 | 中性」。',
    '',
    '[辨析]',
    '列出 2 到 3 个最容易混的近义词，每行一个，格式：近义词 — 和它的区别。没有就给「暂无易混词」。',
    '',
    '[易错]',
    '一条中国学习者最容易犯的错误，用「✗ 错句 → ○ 对句」的形式，再加一句为什么。',
    '',
    '[记忆]',
    '一个记忆钩子：词根、联想、谐音或搭配模板任选，一到两句。',
    '',
    '硬性规则：',
    '每节 2 到 4 行，全文不超过 260 字；不确定就直说，绝不编造；不输出任何解释性旁白。',
  ].join('\n');

  const zhSys = sys
    .replace('[语域]\n2 到 4 个标签加一句说明，例如「偏正式 | 技术用语 | 中性」。',
      '[选词]\n给出 2 到 4 个最合适的英文对应词，每行一个，格式：英文词 — 什么场景用。')

  let user = `词条：${q}`;
  if (dir === 'zh2en') user += '\n（这是中文词条，请帮学习者选出合适的英文说法）';
  if (known) user += `\n参考词典释义（不要照抄，只用来对齐含义）：${known}`;

  return [
    { role: 'system', content: dir === 'zh2en' ? zhSys : sys },
    { role: 'user', content: user },
  ];
}

function buildChatMessages(q, dir, trs, history) {
  const known = trs.slice(0, 6).map((t) => (t.pos ? t.pos + ' ' : '') + t.def).join('；');
  const sys = [
    `你在给一位中国学习者讲解英文${dir === 'zh2en' ? '表达（当前词条是中文：' + q + '）' : '单词「' + q + '」'}。`,
    known ? `参考词典释义：${known}。（不要照抄，也不要重复用户已经知道的内容）` : '',
    '',
    '回答规则：',
    '用中文回答，除非用户要求用英文；',
    '简短直接，通常 2 到 5 句，不要写标题和列表；',
    '举例时给英文句子并附中文翻译；',
    '不确定就直说不确定，不要编造；',
    '不要输出 Markdown 星号和井号。',
  ].filter(Boolean).join('\n');

  const clean = (history || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));

  return [{ role: 'system', content: sys }, ...clean];
}


return { buildMessages: buildMessages, buildChatMessages: buildChatMessages };
});
