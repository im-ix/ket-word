// Run with: node tests/run-engine-tests.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'engine.js'), 'utf8'), sandbox);
for (const file of fs.readdirSync(path.join(root, 'data')).filter(f => f.endsWith('.js'))) {
  vm.runInContext(fs.readFileSync(path.join(root, 'data', file), 'utf8'), sandbox);
}
const E = require(path.join(root, 'engine.js'));
const words = sandbox.window.KET_WORDS;
assert.equal(words.length, 1718);
assert.equal(new Set(words.map(w => w.id)).size, 1718);
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const containsWholeWord = (text, word) => new RegExp(
  '(?<![A-Za-z])' + escapeRegExp(word).replace(/ /g, '\\s+') + '(?![A-Za-z])',
  'i'
).test(text);

// Data completeness
for (const w of words) {
  assert.ok(w.id && w.word && w.cn && w.topic && w.pos, 'fields ' + w.id);
  assert.match(w.ipa, /^\/.+\/$/, 'ipa ' + w.id);
  assert.ok(Array.isArray(w.related) && w.related.length >= 3, 'related ' + w.id);
  assert.ok(Array.isArray(w.sentences) && w.sentences.length >= 2, 'sentences ' + w.id);
  for (const s of w.sentences) assert.ok(s[0] && s[1], 'sentence ' + w.id);
  assert.ok(containsWholeWord(w.sentences[0][0], w.word), 'target sentence ' + w.id);
  assert.ok(!containsWholeWord(E.makeCloze(w.sentences[0][0], w.word), w.word), 'cloze ' + w.id);
  for (const r of w.related) assert.ok(r[0] && r[1], 'related pair ' + w.id);
}

// Answer normalisation and aliases
assert.equal(E.isCorrect('  Apple ', { word: 'apple' }), true);
assert.equal(E.isCorrect('apple.', { word: 'apple' }), false);
assert.equal(E.isCorrect('practise', { word: 'practise', aliases: ['practice'] }), true);
assert.equal(E.isCorrect('post-office', { word: 'post office' }), false);
assert.equal(E.isCorrect('Post   Office', { word: 'post office' }), true);
assert.equal(E.isCorrect('neighbour', { word: 'neighbour', aliases: ['neighbor'] }), true);
assert.equal(E.isCorrect('', { word: 'apple' }), false);
assert.equal(E.makeCloze('She will practise every day.', 'practise'), 'She will ______ every day.');
assert.equal(E.makeCloze('An apple, not pineapple.', 'apple'), 'An ______, not pineapple.');

// Selection constraints
for (const n of [1, 5, 10, 30, 1718]) {
  const picked = E.pickWordIds(words, n);
  assert.equal(picked.length, n);
  assert.equal(new Set(picked).size, n);
  assert.ok(picked.every(id => words.some(w => w.id === id)));
}
assert.equal(E.pickWordIds(words, 0).length, 1);
assert.equal(E.pickWordIds(words, 9999).length, words.length);

// Main flow: wrong -> error book -> break -> resume -> mastery -> wrong again
let now = new Date(2026, 11, 21, 9, 0).getTime();
let state = E.defaultState();
state.settings.count = 3;
const ids = ['apple', 'journey', 'theatre'];
const byId = id => words.find(w => w.id === id);
function answer(input) {
  const entry = byId(E.currentWordId(state.session));
  const result = E.recordAnswer(state, entry, input, now);
  assert.ok(result);
  E.advanceSession(state, now += 1000);
}
function countDays() {
  return Object.keys(state.daily).sort();
}
state.session = E.newSession({ wordIds: ids, now, label: '今日练习' });
answer('aple');          // apple wrong
answer('journey');       // correct
answer('theater');       // accepted alias, no error record
assert.equal(E.isFinished(state.session), true);
assert.deepEqual(E.dueErrorIds(state), ['apple']);
assert.equal(state.errors.apple.wrongCount, 1);
assert.equal(state.errors.apple.correctStreak, 0);
assert.equal(state.totals.sessions, 1);
assert.equal(state.daily[E.dateKey(now)].completed, 1);
assert.equal(state.errors.journey, undefined);
assert.equal(state.errors.theatre, undefined);

// Reload from JSON in the middle of an error review.
const resume = E.requeueError; // no-op; keep state as truth
state.session = E.newSession({ mode: 'errors', wordIds: ['apple'], now, label: '错词复习' });
answer('apple');
assert.equal(state.errors.apple.correctStreak, 1);
assert.equal(state.errors.apple.mastered, false);
const restored = E.sanitizeState(JSON.parse(JSON.stringify(state)), words.map(w => w.id));
assert.deepEqual(restored, state);
assert.equal(E.isFinished(restored.session), true);
const resumed2 = E.sanitizeState(JSON.parse(JSON.stringify(state)), words.map(w => w.id));
resumed2.session = E.newSession({ mode: 'errors', wordIds: ['apple'], now, label: '错词复习' });
state = resumed2;
answer('apple');
assert.equal(state.errors.apple.mastered, true);
assert.deepEqual(E.masteredErrorIds(state), ['apple']);
assert.deepEqual(E.dueErrorIds(state), []);

// Mastered can be put back in the queue; wrong again resets progress.
E.requeueError(state, 'apple');
assert.equal(state.errors.apple.mastered, false);
assert.deepEqual(E.dueErrorIds(state), ['apple']);
state.session = E.newSession({ mode: 'errors', wordIds: ['apple'], now, label: '错词复习' });
answer('appel');
assert.equal(state.errors.apple.wrongCount, 2);
assert.equal(state.errors.apple.correctStreak, 0);
assert.equal(state.errors.apple.mastered, false);

// Resume an unrevealed answer, then mid-reveal, from persisted data.
state = E.defaultState();
state.session = E.newSession({ wordIds: ids, now, label: '今日练习' });
let entry = byId(E.currentWordId(state.session));
E.recordAnswer(state, entry, 'aple', now += 1000);
assert.equal(E.isRevealed(state.session), true);
let mid = E.sanitizeState(JSON.parse(JSON.stringify(state)), words.map(w => w.id));
assert.equal(E.isRevealed(mid.session), true);
assert.equal(E.isFinished(mid.session), false);
assert.equal(E.advanceSession(mid, now += 1000).pos, 1);
// Make sure a pending question with no answer is restored correctly.
let pending = E.sanitizeState(JSON.parse(JSON.stringify(mid)), words.map(w => w.id));
assert.equal(pending.session.pos, 1);
assert.equal(E.isRevealed(pending.session), false);
assert.equal(E.currentWordId(pending.session), 'journey');
// A revealed question accepts one answer; a second submission is rejected.
assert.ok(E.recordAnswer(mid, byId('journey'), 'journey', now));
assert.equal(E.recordAnswer(mid, byId('journey'), 'journey', now), null);
assert.equal(E.isRevealed(mid.session), true);
assert.equal(E.recordAnswer(E.sanitizeState(E.defaultState(), []), byId('journey'), 'journey', now), null);

// Active error review after user removes the word must not resurrect on correct.
state = E.defaultState();
state.session = E.newSession({ mode: 'errors', wordIds: ['apple'], now });
E.recordAnswer(state, byId('apple'), 'aple', now);
E.advanceSession(state, now);
state.session = E.newSession({ mode: 'errors', wordIds: ['apple'], now });
entry = byId(E.currentWordId(state.session));
E.removeError(state, 'apple');
E.recordAnswer(state, entry, 'apple', now);
assert.equal(state.errors.apple, undefined);
assert.equal(state.session.answers[0].correct, true);

// Corrupt / old storage doesn't crash and invalid queue IDs drop the session.
const corrupt = { settings: { count: 'oops' }, session: { wordIds: ['apple', 'nope'], pos: 99, answers: [null, { input: 42 }] }, errors: { nope: { wrongCount: 5 }, apple: { wrongCount: -3, correctStreak: 'NaN', mastered: 1 } }, totals: { answered: 'x' }, daily: { 'bad-key': {}, '2026-12-21': { answered: 2, correct: 1, completed: 0 } } };
const clean = E.sanitizeState(corrupt, words.map(w => w.id));
assert.equal(clean.session, null);
assert.equal(clean.settings.count, 10);
assert.equal(clean.errors.nope, undefined);
assert.equal(clean.errors.apple.wrongCount, 1);
assert.equal(clean.errors.apple.correctStreak, 0);
assert.equal(clean.daily['bad-key'], undefined);
assert.equal(clean.totals.answered, 0);
assert.deepEqual(E.sanitizeState('not-an-object', words.map(w => w.id)), E.defaultState());
assert.deepEqual(E.sanitizeState(null, [words[0].id]), E.defaultState());

// Stats bucket by local calendar day.
state = E.defaultState();
state.session = E.newSession({ wordIds: ['apple'], now });
const beforeMidnight = new Date(2026, 11, 21, 23, 59, 0).getTime();
E.recordAnswer(state, byId('apple'), 'aple', beforeMidnight);
E.advanceSession(state, beforeMidnight + 60000);
assert.equal(E.todayStats(state, new Date(2026, 11, 21, 23, 59, 30).getTime()).answered, 1);
assert.equal(E.todayStats(state, new Date(2026, 11, 22, 0, 1).getTime()).answered, 0);
assert.equal(state.daily['2026-12-21'].completed, 0);
assert.equal(state.daily['2026-12-22'].completed, 1);

// Session counters
const s = E.newSession({ wordIds: ['a', 'b', 'c'], now });
s.answers.push({ wordId: 'a', input: 'a', correct: true }, { wordId: 'b', input: 'x', correct: false }, { wordId: 'c', input: 'c', correct: true });
assert.deepEqual(E.sessionCounts(s), { total: 3, answered: 3, correct: 2, wrong: 1, accuracy: 67 });
assert.deepEqual(E.wrongIds(s), ['b']);
console.log('PASS engine: ' + words.length + ' words, data integrity, answer normalisation, selection, daily flow, error-book mastery, resume/sanitize, removal edge, rollover, counters.');
