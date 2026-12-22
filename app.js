/* KET 拼写练习 — 界面与交互 */
(function () {
  'use strict';

  const E = window.KETEngine;
  const WORDS = Array.isArray(window.KET_WORDS) ? window.KET_WORDS.slice() : [];
  const VIEW = document.getElementById('view');

  if (!E || !WORDS.length) {
    VIEW.innerHTML = '<div class="card empty-state"><h2>词汇数据加载失败</h2><p>请确认 engine.js 和 data 文件夹与本页面在同一目录下。</p></div>';
    return;
  }

  const byId = new Map(WORDS.map(function (w) { return [w.id, w]; }));
  const WORD_IDS = WORDS.map(function (w) { return w.id; });
  const PRESETS = [5, 10, 15, 20, 30];
  const TOPICS = ['全部'].concat(Array.from(new Set(WORDS.map(function (w) { return w.topic; }))));
  const MASTER = E.MASTERY_STREAK;

  const searchIndex = new Map(WORDS.map(function (w) {
    return [w.id, E.normalize([w.word, w.ipa, w.cn, w.topic, w.pos]
      .concat(w.aliases || [])
      .concat(w.related.flat())
      .join(' '))];
  }));

  let storageOK = true;
  let state = loadState();
  let tab = 'daily';
  let libraryQuery = '';
  let libraryTopic = '全部';
  let focusTarget = null;
  let pendingAutoSpeak = null;
  let toastTimer = 0;
  let currentAudio = null;

  /* ---------- 存储 ---------- */

  function loadState() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(E.STORAGE_KEY);
    } catch (err) {
      storageOK = false;
      return E.sanitizeState(null, WORD_IDS);
    }
    if (!raw) return E.sanitizeState(null, WORD_IDS);
    try {
      return E.sanitizeState(JSON.parse(raw), WORD_IDS);
    } catch (err) {
      return E.sanitizeState(null, WORD_IDS);
    }
  }

  function save() {
    if (!storageOK) return;
    try {
      window.localStorage.setItem(E.STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      storageOK = false;
      showToast('浏览器无法保存进度，请检查隐私设置或存储空间');
    }
  }

  /* ---------- 小工具 ---------- */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function highlightWord(text, entry) {
    let safe = esc(text);
    const terms = [entry.word].concat(entry.aliases || []);
    terms.forEach(function (term) {
      safe = safe.replace(E.wordPattern(term), function (match) {
        return '<mark>' + match + '</mark>';
      });
    });
    return safe;
  }

  function formatWhen(timestamp) {
    if (!timestamp) return '—';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '—';
    const time = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    if (E.dateKey(date) === E.dateKey(new Date())) return '今天 ' + time;
    const day = (date.getMonth() + 1) + '月' + date.getDate() + '日';
    return (date.getFullYear() === new Date().getFullYear() ? day : date.getFullYear() + '年' + day) + ' ' + time;
  }

  function todayLabel() {
    try {
      return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
    } catch (err) {
      return E.dateKey(new Date());
    }
  }

  function showToast(message) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function dueIds() {
    return E.dueErrorIds(state).filter(function (id) { return byId.has(id); }).sort(function (a, b) {
      const ra = state.errors[a];
      const rb = state.errors[b];
      return (rb.wrongCount - ra.wrongCount) ||
        ((rb.lastWrongAt || 0) - (ra.lastWrongAt || 0)) ||
        byId.get(a).word.localeCompare(byId.get(b).word);
    });
  }

  function masteredIds() {
    return E.masteredErrorIds(state).filter(function (id) { return byId.has(id); }).sort(function (a, b) {
      const ra = state.errors[a];
      const rb = state.errors[b];
      return ((rb.lastReviewedAt || 0) - (ra.lastReviewedAt || 0)) ||
        byId.get(a).word.localeCompare(byId.get(b).word);
    });
  }

  /* ---------- 英式发音 ---------- */

  function playWord(entry) {
    if (!entry) return;
    if (currentAudio) {
      try { currentAudio.pause(); } catch (err) { /* 忽略 */ }
      currentAudio = null;
    }
    let fellBack = false;
    const fallback = function () {
      if (fellBack) return;
      fellBack = true;
      speakWithBrowser(entry);
    };
    try {
      const audio = new Audio('audio/' + encodeURIComponent(entry.id) + '.m4a');
      currentAudio = audio;
      audio.addEventListener('error', fallback, { once: true });
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch(function (err) {
          if (err && err.name === 'AbortError') return;
          fallback();
        });
      }
    } catch (err) {
      fallback();
    }
  }

  function speakWithBrowser(entry) {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance === 'undefined') {
      showToast('当前浏览器无法播放语音，请参考音标拼读');
      return;
    }
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utterance = new window.SpeechSynthesisUtterance(entry.word);
      utterance.lang = 'en-GB';
      utterance.rate = 0.85;
      const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
      const british = voices.find(function (voice) { return /^en[-_]GB/i.test(voice.lang); });
      if (british) utterance.voice = british;
      synth.speak(utterance);
    } catch (err) {
      showToast('语音播放失败，请参考音标拼读');
    }
  }

  /* ---------- 共用片段 ---------- */

  const SPEAKER_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg>';

  function audioButton(entry) {
    return '<button type="button" class="audio-btn" data-action="speak" data-id="' + esc(entry.id) +
      '" aria-label="播放 ' + esc(entry.word) + ' 的英式读音">' + SPEAKER_SVG + '<span>英式发音</span></button>';
  }

  function renderExtra(entry) {
    const chips = entry.related.map(function (pair) {
      return '<span class="chip"><b>' + esc(pair[0]) + '</b><span>' + esc(pair[1]) + '</span></span>';
    }).join('');
    const examples = entry.sentences.map(function (pair) {
      return '<li><p class="example-en" lang="en">' + highlightWord(pair[0], entry) +
        '</p><p class="example-zh">' + esc(pair[1]) + '</p></li>';
    }).join('');
    return '<div class="word-extra">' +
      '<section class="extra-block" aria-label="相关词语"><h3 class="extra-title">相关词语</h3><div class="chips">' + chips + '</div></section>' +
      '<section class="extra-block" aria-label="例句"><h3 class="extra-title">例句</h3><ol class="examples">' + examples + '</ol></section>' +
      '</div>';
  }

  /* ---------- 今日练习 ---------- */

  function renderDaily() {
    const session = state.session;
    if (!session) return renderHome();
    if (E.isFinished(session)) return renderSummary(session);
    const entry = byId.get(E.currentWordId(session));
    if (!entry) {
      state.session = null;
      save();
      return renderHome();
    }
    return E.isRevealed(session) ? renderReveal(session, entry) : renderPrompt(session, entry);
  }

  function renderHome() {
    const today = E.todayStats(state);
    const dueCount = dueIds().length;
    const todayAcc = today.answered ? Math.round((today.correct / today.answered) * 100) : 0;
    const customValue = PRESETS.indexOf(state.settings.count) === -1 ? String(state.settings.count) : '';
    const chips = PRESETS.map(function (n) {
      const on = n === state.settings.count;
      return '<button type="button" class="count-chip' + (on ? ' active' : '') + '" data-action="set-count" data-count="' + n +
        '" aria-pressed="' + on + '">' + n + ' 词</button>';
    }).join('');
    return '<section class="card hero" aria-labelledby="daily-title">' +
      '<p class="eyebrow">' + esc(todayLabel()) + '</p>' +
      '<h2 id="daily-title" tabindex="-1">今天练几词？</h2>' +
      '<p class="hero-sub">按自己的节奏来。每组随机抽取单词，看中文和例句拼写英文，提交后立刻核对。</p>' +
      '<div class="count-grid" role="group" aria-label="选择每日练习数量">' + chips +
      '<label class="custom-count"><span>自选</span><input id="custom-count" type="number" min="1" max="' + WORDS.length +
      '" step="1" inputmode="numeric" placeholder="1–' + WORDS.length + '" value="' + esc(customValue) +
      '" aria-label="自定义每日练习数量，1 到 ' + WORDS.length + ' 词"><span>词</span></label>' +
      '</div>' +
      '<p class="hero-note">将从 ' + WORDS.length + ' 个 KET 常用词中随机抽取 <b id="start-count-label">' + state.settings.count +
      ' 词</b>，每个单词都配有英式发音、相关词语和例句。</p>' +
      '<div class="home-stats">' +
      '<span class="stat-pill">今日已练 <b>' + today.answered + '</b> 题</span>' +
      '<span class="stat-pill">今日正确率 <b>' + todayAcc + '%</b></span>' +
      '<span class="stat-pill">累计完成 <b>' + state.totals.sessions + '</b> 组</span>' +
      '<button type="button" class="stat-pill stat-link" data-action="goto-errors">待复习错词 <b>' + dueCount + '</b> 个 →</button>' +
      '</div>' +
      '<button type="button" class="btn btn-primary btn-start" data-action="start-daily">开始今日练习 <span aria-hidden="true">→</span></button>' +
      '</section>';
  }

  function sessionTop(session) {
    const counts = E.sessionCounts(session);
    const pct = counts.total ? Math.round((counts.answered / counts.total) * 100) : 0;
    const modeClass = session.mode === 'errors' ? ' errors' : '';
    return '<div class="session-top">' +
      '<div class="session-info"><span class="mode-pill' + modeClass + '">' + esc(session.label || '今日练习') +
      '</span><span class="question-count">第 <b>' + (session.pos + 1) + '</b> / ' + counts.total + ' 题</span></div>' +
      '<button type="button" class="text-btn" data-action="exit-session">结束本组</button>' +
      '</div>' +
      '<div class="progress" role="progressbar" aria-label="本组进度" aria-valuemin="0" aria-valuemax="' + counts.total +
      '" aria-valuenow="' + counts.answered + '"><span style="width:' + pct + '%"></span></div>';
  }

  function renderPrompt(session, entry) {
    const cloze = esc(E.makeCloze(entry.sentences[0][0], entry.word))
      .replace(/(_{3,})/g, '<span class="blank">$1</span>');
    return '<section class="card practice-card" aria-label="拼写练习">' +
      sessionTop(session) +
      '<div class="prompt-area">' +
      '<p class="prompt-label">看中文和例句，拼出英文单词</p>' +
      '<h2 class="prompt-meaning">' + esc(entry.cn) + '<span class="pos-badge">' + esc(entry.pos) + '</span></h2>' +
      '<div class="cloze-box"><p class="cloze-en" lang="en">' + cloze + '</p><p class="cloze-zh">' + esc(entry.sentences[0][1]) + '</p></div>' +
      '<form id="answer-form" class="answer-form" autocomplete="off" novalidate>' +
      '<label class="sr-only" for="answer-input">输入英文拼写</label>' +
      '<input id="answer-input" name="answer" type="text" lang="en" placeholder="在这里输入英文…" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-describedby="input-tip">' +
      '<button type="submit" class="btn btn-primary">检查</button>' +
      '</form>' +
      '<div class="answer-tools">' +
      '<button type="button" class="tool-btn tool-hint" data-action="hint">提示首字母</button>' +
      '<button type="button" class="tool-btn tool-skip" data-action="skip">不会，看答案</button>' +
      '</div>' +
      '<p class="input-tip" id="input-tip">输入后按 Enter 检查，不区分大小写</p>' +
      '</div>' +
      '</section>';
  }

  function renderReveal(session, entry) {
    const answer = session.answers[session.answers.length - 1];
    const ok = answer.correct;
    const typed = answer.input.trim();
    let sub;
    if (ok) {
      if (session.mode === 'errors') {
        const record = state.errors[entry.id];
        const streak = record ? Math.min(record.correctStreak, MASTER) : 1;
        sub = record && record.mastered
          ? '太棒了！连续拼对 ' + MASTER + ' 次，已标记为已掌握。'
          : '已记一次拼对（' + streak + '/' + MASTER + '），继续加油。';
      } else {
        sub = '真棒，下一题继续保持。';
      }
    } else {
      sub = (typed ? '你的拼写：' + esc(typed) : '本题未作答') + ' · 已收入错词本';
    }
    const nextLabel = session.pos + 1 >= session.wordIds.length ? '查看本次结果' : '下一题';
    return '<section class="card practice-card" aria-label="拼写练习">' +
      sessionTop(session) +
      '<div class="feedback ' + (ok ? 'correct' : 'wrong') + '" role="status">' +
      '<span class="feedback-icon" aria-hidden="true">' + (ok ? '✓' : '✕') + '</span>' +
      '<div class="feedback-text"><span>' + (ok ? '拼写正确！' : '拼写有误') + '</span><span class="feedback-sub">' + sub + '</span></div>' +
      '</div>' +
      '<div class="reveal-word">' +
      '<div><h2 class="word-display" lang="en">' + esc(entry.word) + '</h2>' +
      '<p class="word-meta"><span class="ipa">' + esc(entry.ipa) + '</span><span class="accent-label">UK</span>' +
      '<span class="mean-cn">' + esc(entry.cn) + '</span><span class="pos-badge">' + esc(entry.pos) + '</span></p></div>' +
      audioButton(entry) +
      '</div>' +
      renderExtra(entry) +
      '<div class="reveal-actions"><button type="button" id="next-btn" class="btn btn-primary" data-action="next">' + nextLabel +
      ' <span aria-hidden="true">→</span></button></div>' +
      '</section>';
  }

  function renderSummary(session) {
    const counts = E.sessionCounts(session);
    const wrongAnswers = session.answers.filter(function (a) { return !a.correct && byId.has(a.wordId); });
    const dueCount = dueIds().length;
    const note = wrongAnswers.length
      ? '答错的单词已自动收入错词本' + (dueCount ? '，目前共有 ' + dueCount + ' 个待复习单词' : '') +
        '。在错词复习中连续拼对 ' + MASTER + ' 次，就会标记为已掌握。'
      : '全部拼写正确，真棒！';
    const wrongHtml = wrongAnswers.map(function (a) {
      const w = byId.get(a.wordId);
      const typed = a.input.trim();
      return '<li class="wrong-item">' +
        '<div class="wrong-row"><div><span class="wrong-word" lang="en">' + esc(w.word) + '</span> ' +
        '<span class="ipa">' + esc(w.ipa) + '</span><span class="accent-label">UK</span> ' +
        '<span class="wrong-cn">' + esc(w.cn) + '</span><span class="pos-badge">' + esc(w.pos) + '</span></div>' +
        audioButton(w) + '</div>' +
        '<p class="wrong-you">你的拼写：<span>' + (typed ? esc(typed) : '<em>未作答</em>') + '</span></p>' +
        '<details><summary>相关词语与例句</summary>' + renderExtra(w) + '</details>' +
        '</li>';
    }).join('');
    let actions = '';
    if (wrongAnswers.length) {
      actions += '<button type="button" class="btn btn-primary" data-action="review-session-wrong">复习本组错词（' + wrongAnswers.length + ' 词）</button>';
    }
    if (dueCount) {
      actions += '<button type="button" class="btn ' + (wrongAnswers.length ? 'btn-secondary' : 'btn-primary') +
        '" data-action="review-due">复习错词本（' + dueCount + ' 词）</button>';
    }
    actions += '<button type="button" class="btn btn-secondary" data-action="start-daily">再练一组（' + state.settings.count + ' 词）</button>';
    actions += '<button type="button" class="btn btn-ghost" data-action="goto-errors">查看错词本</button>';
    actions += '<button type="button" class="btn btn-ghost" data-action="home">返回首页</button>';
    return '<section class="card summary-card" aria-labelledby="summary-title">' +
      '<p class="eyebrow">' + esc(session.label || '练习完成') + '</p>' +
      '<h2 id="summary-title" tabindex="-1">本组练习完成！</h2>' +
      '<div class="score-row">' +
      '<div class="score-ring" role="img" aria-label="正确率 ' + counts.accuracy + '%" style="--pct:' + counts.accuracy + '">' +
      '<div class="score-inner"><b>' + counts.accuracy + '%</b><span>正确率</span></div></div>' +
      '<div class="score-facts">' +
      '<p>拼写正确 <b>' + counts.correct + '</b> / ' + counts.total + ' 题</p>' +
      '<p>本组错词 <b>' + wrongAnswers.length + '</b> 个</p>' +
      '<p class="muted-line">累计已练 ' + state.totals.answered + ' 题 · 累计完成 ' + state.totals.sessions + ' 组</p>' +
      '</div></div>' +
      '<p class="summary-note' + (wrongAnswers.length ? '' : ' success') + '">' + note + '</p>' +
      (wrongAnswers.length ? '<div class="wrong-section"><h3 class="sub-title">本组错词</h3><ul class="wrong-list">' + wrongHtml + '</ul></div>' : '') +
      '<div class="summary-actions">' + actions + '</div>' +
      '</section>';
  }

  /* ---------- 错词本 ---------- */

  function renderErrorCard(id, mastered) {
    const entry = byId.get(id);
    const record = state.errors[id];
    const streak = Math.max(0, Math.min(record.correctStreak, MASTER));
    let dots = '';
    for (let i = 0; i < MASTER; i++) dots += '<i class="dot' + (i < streak ? ' on' : '') + '"></i>';
    const tags = '<span class="tag tag-warn">累计拼错 ' + record.wrongCount + ' 次</span>' +
      (mastered
        ? '<span class="tag tag-ok">已掌握</span>'
        : '<span class="tag tag-streak" aria-label="连续拼对 ' + streak + ' 次，共需 ' + MASTER + ' 次">连续拼对 <span class="streak-dots" aria-hidden="true">' + dots + '</span> ' + streak + '/' + MASTER + '</span>') +
      (record.lastWrongAt ? '<span class="muted-time">最近出错：' + esc(formatWhen(record.lastWrongAt)) + '</span>' : '');
    return '<article class="card error-card' + (mastered ? ' mastered' : '') + '" data-error-id="' + esc(id) + '">' +
      '<div class="error-top"><div><h3 class="error-word" lang="en">' + esc(entry.word) + '</h3>' +
      '<p class="word-meta"><span class="ipa">' + esc(entry.ipa) + '</span><span class="accent-label">UK</span>' +
      '<span class="mean-cn">' + esc(entry.cn) + '</span><span class="pos-badge">' + esc(entry.pos) + '</span></p></div>' +
      audioButton(entry) + '</div>' +
      '<div class="error-tags">' + tags + '</div>' +
      '<details class="error-details"><summary>相关词语与例句</summary>' + renderExtra(entry) + '</details>' +
      '<div class="row-actions">' +
      (mastered ? '<button type="button" class="btn-small accent" data-action="requeue-error" data-id="' + esc(id) + '">重新加入复习</button>' : '') +
      '<button type="button" class="btn-small danger" data-action="remove-error" data-id="' + esc(id) + '">移出错词本</button>' +
      '</div>' +
      '</article>';
  }

  function renderErrors() {
    const due = dueIds();
    const mastered = masteredIds();
    const hasActive = state.session && !E.isFinished(state.session);
    const backLabel = hasActive ? '继续当前练习' : '去今日练习';
    let html = '<section class="errors-view" aria-labelledby="errors-title">' +
      '<header class="section-head"><p class="eyebrow">专属错词本</p>' +
      '<h2 id="errors-title" tabindex="-1">把拼错的词练熟</h2>' +
      '<p>练习里拼错的单词会自动收入这里。在错词复习中连续拼对 ' + MASTER + ' 次，就会标记为“已掌握”；再次拼错则重新回到待复习。</p></header>';
    if (due.length) {
      html += '<div class="review-bar"><div><p class="review-label">待复习错词</p><p class="review-count"><strong>' + due.length +
        '</strong> 个单词等待巩固</p></div>' +
        '<button type="button" class="btn btn-primary" data-action="review-due">开始错词复习（' + due.length + ' 词）</button></div>';
      html += '<div class="error-list">' + due.map(function (id) { return renderErrorCard(id, false); }).join('') + '</div>';
    } else if (!mastered.length) {
      html += '<div class="card empty-state"><div class="empty-art" aria-hidden="true">✓</div>' +
        '<h3>错词本还是空的</h3><p>在今日练习里拼错的单词会自动出现在这里，方便你集中复习。</p>' +
        '<button type="button" class="btn btn-primary" data-action="goto-daily">' + backLabel + ' <span aria-hidden="true">→</span></button></div>';
    } else {
      html += '<div class="card calm-card"><div class="empty-art small" aria-hidden="true">✓</div>' +
        '<div><h3>待复习的错词已全部清空</h3><p>保持得不错！已掌握的单词仍保留在下方，可以随时重新复习。</p></div>' +
        '<button type="button" class="btn btn-secondary" data-action="goto-daily">' + backLabel + '</button></div>';
    }
    if (mastered.length) {
      html += '<section class="mastered-section" aria-labelledby="mastered-title">' +
        '<div class="subhead"><h3 id="mastered-title">已掌握</h3><span class="count-pill">' + mastered.length + '</span></div>' +
        '<div class="error-list">' + mastered.map(function (id) { return renderErrorCard(id, true); }).join('') + '</div></section>';
    }
    html += '</section>';
    return html;
  }

  /* ---------- 单词本 ---------- */

  function libraryCard(entry) {
    return '<article class="card lib-card" data-lib-id="' + esc(entry.id) + '">' +
      '<div class="lib-top"><div><h3 class="lib-word" lang="en">' + esc(entry.word) + '</h3>' +
      '<p class="lib-meta"><span class="ipa">' + esc(entry.ipa) + '</span><span class="accent-label">UK</span>' +
      '<span class="lib-cn">' + esc(entry.cn) + '</span><span class="pos-badge">' + esc(entry.pos) + '</span></p></div>' +
      audioButton(entry) + '</div>' +
      '<span class="lib-topic">' + esc(entry.topic) + '</span>' +
      '<details><summary>相关词语与例句</summary>' + renderExtra(entry) + '</details>' +
      '</article>';
  }

  function renderLibrary() {
    const topicChips = TOPICS.map(function (topic) {
      const on = topic === libraryTopic;
      return '<button type="button" class="topic-chip' + (on ? ' active' : '') + '" data-action="set-topic" data-topic="' + esc(topic) +
        '" aria-pressed="' + on + '">' + esc(topic) + '</button>';
    }).join('');
    return '<section class="library-view" aria-labelledby="library-title">' +
      '<header class="section-head"><p class="eyebrow">随身词汇表</p>' +
      '<h2 id="library-title" tabindex="-1">单词本</h2>' +
      '<p>收录 ' + WORDS.length + ' 个 KET 常用词，按主题整理。展开卡片可以查看相关词语和例句，点击喇叭听英式发音。</p></header>' +
      '<div class="library-toolbar">' +
      '<label class="search-box"><svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" focusable="false"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>' +
      '<span class="sr-only">搜索单词</span>' +
      '<input id="library-search" type="search" placeholder="搜索英文、中文或音标…" value="' + esc(libraryQuery) + '" autocomplete="off" autocapitalize="none" spellcheck="false"></label>' +
      '<div class="topic-row" role="group" aria-label="按主题筛选">' + topicChips + '</div>' +
      '</div>' +
      '<p id="library-count" class="result-count" aria-live="polite"></p>' +
      '<div id="library-list" class="library-grid">' + WORDS.map(libraryCard).join('') + '</div>' +
      '<div id="library-empty" class="card empty-state" hidden><div class="empty-art" aria-hidden="true">Aa</div>' +
      '<h3>没有找到匹配的单词</h3><p>换个关键词，或者切换到“全部”主题再试试。</p></div>' +
      '</section>';
  }

  function filterLibraryCards() {
    const list = document.getElementById('library-list');
    if (!list) return;
    const query = E.normalize(libraryQuery);
    let shown = 0;
    Array.prototype.forEach.call(list.children, function (card) {
      const id = card.getAttribute('data-lib-id');
      const entry = byId.get(id);
      const ok = !!entry &&
        (!query || (searchIndex.get(id) || '').indexOf(query) !== -1) &&
        (libraryTopic === '全部' || entry.topic === libraryTopic);
      card.hidden = !ok;
      if (ok) shown += 1;
    });
    const count = document.getElementById('library-count');
    if (count) count.textContent = '显示 ' + shown + ' / ' + WORDS.length + ' 个单词';
    const empty = document.getElementById('library-empty');
    if (empty) empty.hidden = shown !== 0;
    list.hidden = shown === 0;
  }

  /* ---------- 渲染与焦点 ---------- */

  function renderChrome() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (button) {
      const on = button.getAttribute('data-tab') === tab;
      button.classList.toggle('active', on);
      if (on) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const badge = document.getElementById('error-badge');
    if (badge) {
      const count = dueIds().length;
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.hidden = count === 0;
    }
    const warning = document.getElementById('storage-warning');
    if (warning) warning.hidden = storageOK;
  }

  function render() {
    renderChrome();
    if (tab === 'daily') VIEW.innerHTML = renderDaily();
    else if (tab === 'errors') VIEW.innerHTML = renderErrors();
    else VIEW.innerHTML = renderLibrary();
    if (tab === 'library') filterLibraryCards();
    if (pendingAutoSpeak) {
      const id = pendingAutoSpeak;
      pendingAutoSpeak = null;
      playWord(byId.get(id));
    }
    if (focusTarget) {
      const selector = focusTarget;
      focusTarget = null;
      const target = VIEW.querySelector(selector);
      if (target) target.focus();
    }
  }

  /* ---------- 练习操作 ---------- */

  function syncCountUI(count) {
    Array.prototype.forEach.call(document.querySelectorAll('.count-chip'), function (chip) {
      const on = Number(chip.getAttribute('data-count')) === count;
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    const label = document.getElementById('start-count-label');
    if (label) label.textContent = count + ' 词';
  }

  function confirmReplace() {
    const session = state.session;
    if (session && !E.isFinished(session)) {
      return window.confirm('当前还有一组练习没有完成。开始新的练习会放弃当前这组，已答题目的记录仍会保留。要继续吗？');
    }
    return true;
  }

  function startSession(mode, ids, label) {
    if (!ids || !ids.length) {
      showToast('没有可练习的单词');
      return;
    }
    state.session = E.newSession({ mode: mode, label: label, wordIds: ids, now: Date.now() });
    save();
    tab = 'daily';
    pendingAutoSpeak = null;
    focusTarget = '#answer-input';
    render();
  }

  function startDaily() {
    const input = document.getElementById('custom-count');
    let count = state.settings.count;
    if (input) {
      const raw = input.value.trim();
      const typed = Number(raw);
      if (raw !== '' && Number.isInteger(typed) && typed >= 1 && typed <= WORDS.length) count = typed;
    }
    count = E.intInRange(count, 1, WORDS.length, Math.min(10, WORDS.length));
    state.settings.count = count;
    save();
    if (!confirmReplace()) {
      render();
      return;
    }
    startSession('daily', E.pickWordIds(WORDS, count), '今日练习');
  }

  function submitAnswer(rawInput) {
    const session = state.session;
    if (!session || E.isFinished(session) || E.isRevealed(session)) return;
    const entry = byId.get(E.currentWordId(session));
    if (!entry) return;
    const recorded = E.recordAnswer(state, entry, rawInput, Date.now());
    if (!recorded) return;
    save();
    pendingAutoSpeak = entry.id;
    focusTarget = '#next-btn';
    render();
  }

  function advanceCurrent() {
    const session = state.session;
    if (!session || E.isFinished(session) || !E.isRevealed(session)) return;
    E.advanceSession(state, Date.now());
    save();
    focusTarget = E.isFinished(state.session) ? '#summary-title' : '#answer-input';
    render();
  }

  function hintAnswer() {
    const session = state.session;
    if (!session || E.isRevealed(session) || E.isFinished(session)) return;
    const entry = byId.get(E.currentWordId(session));
    const input = document.getElementById('answer-input');
    if (!entry || !input) return;
    if (input.value === '') {
      input.value = entry.word.charAt(0);
      showToast('已填好首字母，接着拼下去吧');
    } else {
      showToast('继续拼写吧，拼完按 Enter 检查');
    }
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (err) { /* 忽略 */ }
  }

  function exitSession() {
    const session = state.session;
    if (!session) return;
    if (!E.isFinished(session) && !window.confirm('确定结束本组练习吗？已答题目的记录会保留，本组不会计入完成次数。')) return;
    state.session = null;
    save();
    tab = 'daily';
    focusTarget = '#daily-title';
    render();
    showToast('已结束本组，今日已答记录已保留');
  }

  function reviewSessionWrong() {
    const session = state.session;
    if (!session) return;
    const ids = [];
    E.wrongIds(session).forEach(function (id) {
      if (byId.has(id) && ids.indexOf(id) === -1) ids.push(id);
    });
    if (!ids.length) {
      showToast('本组没有拼错的单词');
      return;
    }
    if (!confirmReplace()) return;
    startSession('errors', ids, '本组错词复习');
  }

  function reviewDue() {
    const ids = dueIds();
    if (!ids.length) {
      showToast('目前没有待复习的错词');
      return;
    }
    if (!confirmReplace()) return;
    startSession('errors', ids, '错词复习');
  }

  function removeError(id) {
    const entry = byId.get(id);
    if (!entry || !state.errors[id]) return;
    if (!window.confirm('确定把 “' + entry.word + '” 移出错词本吗？')) return;
    E.removeError(state, id);
    save();
    focusTarget = '#errors-title';
    render();
    showToast('已把 ' + entry.word + ' 移出错词本');
  }

  function requeueError(id) {
    const entry = byId.get(id);
    if (!entry || !state.errors[id]) return;
    E.requeueError(state, id);
    save();
    focusTarget = '[data-error-id="' + id + '"] .audio-btn';
    render();
    showToast('已把 ' + entry.word + ' 重新加入待复习');
  }

  function setTopic(topic) {
    if (TOPICS.indexOf(topic) === -1) return;
    libraryTopic = topic;
    Array.prototype.forEach.call(document.querySelectorAll('.topic-chip'), function (chip) {
      const on = chip.getAttribute('data-topic') === topic;
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    filterLibraryCards();
  }

  function switchTab(name) {
    if (name !== 'daily' && name !== 'errors' && name !== 'library') return;
    if (tab === name) return;
    tab = name;
    pendingAutoSpeak = null;
    if (name === 'errors') focusTarget = '#errors-title';
    else if (name === 'library') focusTarget = '#library-title';
    else if (!state.session) focusTarget = '#daily-title';
    else if (E.isFinished(state.session)) focusTarget = '#summary-title';
    else if (E.isRevealed(state.session)) focusTarget = '#next-btn';
    else focusTarget = '#answer-input';
    render();
  }

  function handleAction(action, el) {
    switch (action) {
      case 'tab':
        switchTab(el.getAttribute('data-tab'));
        break;
      case 'set-count': {
        const count = E.intInRange(el.getAttribute('data-count'), 1, WORDS.length, 10);
        state.settings.count = count;
        save();
        focusTarget = '[data-action="set-count"][data-count="' + count + '"]';
        render();
        break;
      }
      case 'start-daily':
        startDaily();
        break;
      case 'hint':
        hintAnswer();
        break;
      case 'skip': {
        const input = document.getElementById('answer-input');
        submitAnswer(input ? input.value : '');
        break;
      }
      case 'next':
        advanceCurrent();
        break;
      case 'exit-session':
        exitSession();
        break;
      case 'home':
        state.session = null;
        save();
        tab = 'daily';
        focusTarget = '#daily-title';
        render();
        break;
      case 'review-session-wrong':
        reviewSessionWrong();
        break;
      case 'review-due':
      case 'start-errors':
        reviewDue();
        break;
      case 'goto-errors':
        switchTab('errors');
        break;
      case 'goto-daily':
        switchTab('daily');
        break;
      case 'remove-error':
        removeError(el.getAttribute('data-id'));
        break;
      case 'requeue-error':
        requeueError(el.getAttribute('data-id'));
        break;
      case 'set-topic':
        setTopic(el.getAttribute('data-topic'));
        break;
      case 'speak':
        playWord(byId.get(el.getAttribute('data-id')));
        break;
    }
  }

  /* ---------- 事件 ---------- */

  document.addEventListener('click', function (event) {
    const el = event.target.closest('[data-action]');
    if (!el || el.disabled) return;
    handleAction(el.getAttribute('data-action'), el);
  });

  VIEW.addEventListener('submit', function (event) {
    if (event.target.id !== 'answer-form') return;
    event.preventDefault();
    const input = document.getElementById('answer-input');
    submitAnswer(input ? input.value : '');
  });

  VIEW.addEventListener('input', function (event) {
    const target = event.target;
    if (target.id === 'library-search') {
      libraryQuery = target.value;
      filterLibraryCards();
      return;
    }
    if (target.id === 'custom-count') {
      const raw = target.value.trim();
      if (raw === '') return;
      const count = Number(raw);
      if (Number.isInteger(count) && count >= 1 && count <= WORDS.length) {
        state.settings.count = count;
        save();
        syncCountUI(count);
      }
    }
  });

  VIEW.addEventListener('change', function (event) {
    const target = event.target;
    if (target.id !== 'custom-count') return;
    const raw = target.value.trim();
    let count = state.settings.count;
    if (raw !== '') count = Number(raw);
    if (!Number.isInteger(count) || count < 1 || count > WORDS.length) {
      const fallback = raw !== '' ? E.intInRange(raw, 1, WORDS.length, state.settings.count) : state.settings.count;
      count = E.intInRange(fallback, 1, WORDS.length, Math.min(10, WORDS.length));
      showToast('数量需为 1–' + WORDS.length + ' 的整数，已调整为 ' + count);
    }
    state.settings.count = count;
    save();
    target.value = PRESETS.indexOf(count) === -1 ? String(count) : '';
    syncCountUI(count);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (tab !== 'daily') return;
    const session = state.session;
    if (!session || E.isFinished(session) || !E.isRevealed(session)) return;
    const target = event.target;
    if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, select, summary')) return;
    event.preventDefault();
    advanceCurrent();
  });

  const wordCount = document.getElementById('word-count');
  if (wordCount) wordCount.textContent = String(WORDS.length);
  render();

  // 调试与测试时只读引用，不影响界面状态。
  window.KETApp = {
    getState: function () { return state; },
    getTab: function () { return tab; }
  };
})();
