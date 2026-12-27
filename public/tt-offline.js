/* tt-offline.js — fila offline e cronômetro (item 6, 2026-12-27).
   Lógica pura, sem DOM: roda no navegador (window.TTOffline) e nos
   testes unitários do Node (module.exports). O app.js guarda a fila no
   localStorage; aqui ficam as regras que não podem falhar:
   - cada ação tem um id único (clientActionId) e nunca entra duas vezes;
   - ao sincronizar, só sai da fila o que o servidor confirmou;
   - o cronômetro é calculado pelo horário real (instante de término),
     então trocar de tela/app não atrasa nem adianta o descanso. */
(function (global) {
  'use strict';

  function newActionId() {
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return global.crypto.randomUUID();
      }
    } catch (_) { /* cai no reserva abaixo */ }
    return 'tt-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 10) + '-' +
      Math.random().toString(36).slice(2, 10);
  }

  // Coloca a ação na fila sem duplicar: se o id já existe, a fila não muda.
  function enqueue(queue, action) {
    const q = Array.isArray(queue) ? queue.slice() : [];
    const item = { ...action };
    if (!item.clientActionId) item.clientActionId = newActionId();
    if (q.some((a) => a && a.clientActionId === item.clientActionId)) {
      return { queue: q, action: item, added: false };
    }
    q.push(item);
    return { queue: q, action: item, added: true };
  }

  // Envia a fila em ordem com o sender injetado (async, lança em falha).
  // Falha de rede mantém o item na fila para a próxima tentativa; o
  // servidor reconhece o clientActionId e não grava duas vezes.
  async function flush(queue, sender) {
    const q = Array.isArray(queue) ? queue.slice() : [];
    const remaining = [];
    let sent = 0;
    for (const item of q) {
      try {
        await sender(item);
        sent += 1;
      } catch (_) {
        remaining.push(item);
      }
    }
    return { remaining, sent };
  }

  // Segundos restantes do descanso pelo relógio real.
  function timerLeftSeconds(endAt, now) {
    const left = Math.ceil((Number(endAt) - Number(now)) / 1000);
    return Number.isFinite(left) ? Math.max(0, left) : 0;
  }

  function formatClock(totalSeconds) {
    const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  const api = { newActionId, enqueue, flush, timerLeftSeconds, formatClock };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.TTOffline = api;
})(typeof window !== 'undefined' ? window : globalThis);
