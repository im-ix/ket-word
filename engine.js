/*
 * KET 拼写练习 - state and rules.
 * Pure functions only: usable from the browser and from Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KETEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'ket-spelling-v1';
  const MASTERY_STREAK = 2;

  function normalize(text) {
    return String(text == null ? '' : text)
      .normalize('NFKC')
      .replace(/[\u2018\u2019\u02BC`´]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Whole-word, case-insensitive pattern for a vocabulary item (phrases allowed).
  function wordPattern(word) {
    return new RegExp(
      '(?<![A-Za-z])' + escapeRegExp(word).replace(/ /g, '\\s+') + '(?![A-Za-z])',
      'gi'
    );
  }

  function isCorrect(input, entry) {
    const value = normalize(input);
    if (!value) return false;
    return [entry.word].concat(entry.aliases || []).some(function (accepted) {
      return normalize(accepted) === value;
    });
  }

  function makeCloze(sentence, word) {
    return String(sentence).replace(wordPattern(word), '______');
  }

  function pad(number) {
    return String(number).padStart(2, '0');
  }

  function dateKey(value) {
    const date = value instanceof Date ? value : new Date(value);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function defaultState() {
    return {
      version: 1,
      settings: { count: 10 },
      session: null,
      errors: {},
      daily: {},
      totals: { answered: 0, correct: 0, sessions: 0 }
    };
  }

  function intInRange(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }

  function shuffle(items, rng) {
    const random = rng || Math.random;
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.floor(random() * (i + 1)));
      const temp = out[i];
      out[i] = out[j];
      out[j] = temp;
    }
    return out;
  }

  function pickWordIds(words, count, rng) {
    if (!words.length) return [];
    const amount = intInRange(count, 1, words.length, 1);
    return shuffle(words.map(function (w) { return w.id; }), rng).slice(0, amount);
  }

  function newSession(options) {
    const now = options.now == null ? Date.now() : options.now;
    return {
      id: options.id || now + '-' + Math.random().toString(36).slice(2, 8),
      mode: options.mode === 'errors' ? 'errors' : 'daily',
      label: options.label || '',
      wordIds: options.wordIds.slice(),
      pos: 0,
      answers: [],
      startedAt: now,
      completedAt: null
    };
  }

  function isFinished(session) {
    return !session || session.pos >= session.wordIds.length;
  }

  function isRevealed(session) {
    return !!session && !isFinished(session) && session.answers.length > session.pos;
  }

  function currentWordId(session) {
    if (isFinished(session)) return null;
    return session.wordIds[session.pos];
  }

  function sessionCounts(session) {
    const answers = session ? session.answers : [];
    const correct = answers.filter(function (a) { return a.correct; }).length;
    const total = session ? session.wordIds.length : 0;
    return {
      total: total,
      answered: answers.length,
      correct: correct,
      wrong: answers.length - correct,
      accuracy: answers.length ? Math.round((correct / answers.length) * 100) : 0
    };
  }

  function wrongIds(session) {
    if (!session) return [];
    return session.answers.filter(function (a) { return !a.correct; }).map(function (a) { return a.wordId; });
  }

  function ensureError(state, id) {
    if (!state.errors[id]) {
      state.errors[id] = {
        wrongCount: 0,
        correctStreak: 0,
        mastered: false,
        lastWrongAt: null,
        lastReviewedAt: null
      };
    }
    return state.errors[id];
  }

  function ensureDay(state, key) {
    if (!state.daily[key]) state.daily[key] = { answered: 0, correct: 0, completed: 0 };
    return state.daily[key];
  }

  // Record the answer for the current unrevealed question. Returns null when
  // there is no question waiting for an answer.
  function recordAnswer(state, entry, input, now) {
    const time = now == null ? Date.now() : now;
    const session = state.session;
    if (!session || isFinished(session) || isRevealed(session)) return null;
    if (session.wordIds[session.pos] !== entry.id) return null;

    const raw = String(input == null ? '' : input);
    const correct = isCorrect(raw, entry);
    session.answers.push({ wordId: entry.id, input: raw, correct: correct, at: time });

    const day = ensureDay(state, dateKey(time));
    day.answered += 1;
    state.totals.answered += 1;
    if (correct) {
      day.correct += 1;
      state.totals.correct += 1;
    }

    if (!correct) {
      // A wrong answer always (re)opens the word in the error book.
      const record = ensureError(state, entry.id);
      record.wrongCount += 1;
      record.correctStreak = 0;
      record.mastered = false;
      record.lastWrongAt = time;
      if (session.mode === 'errors') record.lastReviewedAt = time;
    } else if (session.mode === 'errors') {
      // A word removed from the error book while its review session is still
      // open must not quietly reappear just because the user got it right.
      const record = state.errors[entry.id];
      if (record) {
        record.correctStreak += 1;
        record.mastered = record.correctStreak >= MASTERY_STREAK;
        record.lastReviewedAt = time;
      }
    }
    return session.answers[session.answers.length - 1];
  }

  // Move past the revealed answer. The last advance closes the session.
  function advanceSession(state, now) {
    const time = now == null ? Date.now() : now;
    const session = state.session;
    if (!session || isFinished(session) || !isRevealed(session)) return null;
    session.pos += 1;
    if (isFinished(session)) {
      session.completedAt = time;
      ensureDay(state, dateKey(time)).completed += 1;
      state.totals.sessions += 1;
    }
    return session;
  }

  function errorIds(state, mastered) {
    return Object.keys(state.errors).filter(function (id) {
      return Boolean(state.errors[id].mastered) === mastered;
    });
  }

  function dueErrorIds(state) { return errorIds(state, false); }
  function masteredErrorIds(state) { return errorIds(state, true); }

  function requeueError(state, id) {
    const record = state.errors[id];
    if (!record) return;
    record.mastered = false;
    record.correctStreak = 0;
  }

  function removeError(state, id) {
    delete state.errors[id];
  }

  function todayStats(state, now) {
    const time = now == null ? Date.now() : now;
    const day = state.daily[dateKey(time)];
    return day ? { answered: day.answered, correct: day.correct, completed: day.completed } : { answered: 0, correct: 0, completed: 0 };
  }

  // Merge an untrusted stored object into a clean state. A session is kept only
  // when its queue is valid and its answers are contiguous.
  function sanitizeState(raw, validIds) {
    const state = defaultState();
    if (!raw || typeof raw !== 'object') return state;
    const ids = new Set(validIds || []);
    const maxCount = validIds && validIds.length ? validIds.length : 100;

    if (raw.settings && typeof raw.settings === 'object') {
      state.settings.count = intInRange(raw.settings.count, 1, maxCount, Math.min(10, maxCount));
    }

    if (raw.errors && typeof raw.errors === 'object') {
      Object.keys(raw.errors).forEach(function (id) {
        if (validIds && !ids.has(id)) return;
        const record = raw.errors[id];
        if (!record || typeof record !== 'object') return;
        state.errors[id] = {
          wrongCount: intInRange(record.wrongCount, 1, 1000000, 1),
          correctStreak: intInRange(record.correctStreak, 0, 1000000, 0),
          mastered: Boolean(record.mastered),
          lastWrongAt: Number.isFinite(Number(record.lastWrongAt)) && record.lastWrongAt ? Number(record.lastWrongAt) : null,
          lastReviewedAt: Number.isFinite(Number(record.lastReviewedAt)) && record.lastReviewedAt ? Number(record.lastReviewedAt) : null
        };
      });
    }

    if (raw.daily && typeof raw.daily === 'object') {
      Object.keys(raw.daily).forEach(function (key) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
        const day = raw.daily[key];
        if (!day || typeof day !== 'object') return;
        state.daily[key] = {
          answered: intInRange(day.answered, 0, 1000000, 0),
          correct: intInRange(day.correct, 0, 1000000, 0),
          completed: intInRange(day.completed, 0, 1000000, 0)
        };
      });
    }

    if (raw.totals && typeof raw.totals === 'object') {
      state.totals = {
        answered: intInRange(raw.totals.answered, 0, 100000000, 0),
        correct: intInRange(raw.totals.correct, 0, 100000000, 0),
        sessions: intInRange(raw.totals.sessions, 0, 100000000, 0)
      };
    }

    const session = raw.session;
    if (session && typeof session === 'object' && Array.isArray(session.wordIds) && session.wordIds.length) {
      const queue = session.wordIds;
      const queueValid = queue.every(function (id) { return !validIds || ids.has(id); });
      if (queueValid) {
        const answers = (Array.isArray(session.answers) ? session.answers : []).slice(0, queue.length).map(function (answer, index) {
          return {
            wordId: queue[index],
            input: String(answer && answer.input != null ? answer.input : ''),
            correct: Boolean(answer && answer.correct),
            at: Number.isFinite(Number(answer && answer.at)) ? Number(answer.at) : 0
          };
        });
        let pos = intInRange(session.pos, 0, queue.length, 0);
        // Answers always cover [0, pos) and optionally the revealed question at pos.
        if (pos > answers.length) pos = answers.length;
        answers.length = Math.min(answers.length, pos === queue.length ? pos : pos + 1);
        state.session = {
          id: String(session.id || 'restored'),
          mode: session.mode === 'errors' ? 'errors' : 'daily',
          label: typeof session.label === 'string' ? session.label : '',
          wordIds: queue.slice(),
          pos: pos,
          answers: answers,
          startedAt: Number.isFinite(Number(session.startedAt)) ? Number(session.startedAt) : Date.now(),
          completedAt: pos >= queue.length
            ? (Number.isFinite(Number(session.completedAt)) ? Number(session.completedAt) : null)
            : null
        };
      }
    }
    return state;
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    MASTERY_STREAK: MASTERY_STREAK,
    normalize: normalize,
    escapeRegExp: escapeRegExp,
    wordPattern: wordPattern,
    isCorrect: isCorrect,
    makeCloze: makeCloze,
    dateKey: dateKey,
    defaultState: defaultState,
    intInRange: intInRange,
    shuffle: shuffle,
    pickWordIds: pickWordIds,
    newSession: newSession,
    isFinished: isFinished,
    isRevealed: isRevealed,
    currentWordId: currentWordId,
    sessionCounts: sessionCounts,
    wrongIds: wrongIds,
    recordAnswer: recordAnswer,
    advanceSession: advanceSession,
    dueErrorIds: dueErrorIds,
    masteredErrorIds: masteredErrorIds,
    requeueError: requeueError,
    removeError: removeError,
    todayStats: todayStats,
    sanitizeState: sanitizeState
  };
});
