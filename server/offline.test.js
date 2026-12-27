// offline.test.js — fila offline e cronômetro (item 6).
// Testa a mesma lógica pura que o navegador usa (public/tt-offline.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const offline = require('../public/tt-offline.js');

test('enqueue gera id único e não duplica o mesmo id', () => {
  const a = offline.enqueue([], { type: 'session_finish', workoutId: 7 });
  assert.equal(a.added, true);
  assert.ok(a.action.clientActionId);
  const b = offline.enqueue(a.queue, a.action);
  assert.equal(b.added, false);
  assert.equal(b.queue.length, 1);
  const c = offline.enqueue(b.queue, { type: 'session_finish', workoutId: 8 });
  assert.equal(c.queue.length, 2);
  assert.notEqual(c.action.clientActionId, a.action.clientActionId);
});

test('flush envia em ordem e mantém na fila só o que falhou', async () => {
  const queue = [
    { clientActionId: 'a1', workoutId: 1 },
    { clientActionId: 'a2', workoutId: 2 },
    { clientActionId: 'a3', workoutId: 3 },
  ];
  const sentIds = [];
  const first = await offline.flush(queue, async (item) => {
    if (item.clientActionId === 'a2') throw new Error('sem internet');
    sentIds.push(item.clientActionId);
  });
  assert.deepEqual(sentIds, ['a1', 'a3']);
  assert.equal(first.sent, 2);
  assert.deepEqual(first.remaining.map((i) => i.clientActionId), ['a2']);
  // Internet voltou: a segunda tentativa esvazia a fila.
  const second = await offline.flush(first.remaining, async () => {});
  assert.equal(second.sent, 1);
  assert.equal(second.remaining.length, 0);
});

test('cronômetro pelo relógio real: trocar de tela não atrasa', () => {
  const start = 1_700_000_000_000;
  const endAt = start + 90_000;
  assert.equal(offline.timerLeftSeconds(endAt, start), 90);
  // 45s depois (app em segundo plano, sem nenhum tick no meio):
  assert.equal(offline.timerLeftSeconds(endAt, start + 45_000), 45);
  assert.equal(offline.timerLeftSeconds(endAt, endAt), 0);
  assert.equal(offline.timerLeftSeconds(endAt, endAt + 60_000), 0);
});

test('formatClock mostra mm:ss', () => {
  assert.equal(offline.formatClock(0), '00:00');
  assert.equal(offline.formatClock(65), '01:05');
  assert.equal(offline.formatClock(120), '02:00');
});
