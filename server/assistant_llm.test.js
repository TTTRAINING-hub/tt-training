// assistant_llm.test.js — testes do cérebro LLM com fetch mockado.
const test = require('node:test');
const assert = require('node:assert');
const llm = require('./assistant_llm');

function mockFetch(capture, { ok = true, text = 'Resposta do LLM' } = {}) {
  return async (url, opts) => {
    capture.url = url;
    capture.opts = opts;
    capture.body = JSON.parse(opts.body);
    return {
      ok,
      json: async () => ({
        candidates: [{ content: { parts: [{ text }] } }],
      }),
    };
  };
}

test('sem chave: não chama a API e retorna null (fallback)', async () => {
  let called = false;
  const out = await llm.askLlm('oi', [], {
    env: {},
    fetchImpl: async () => { called = true; },
  });
  assert.equal(out, null);
  assert.equal(called, false);
  assert.equal(llm.isConfigured({}), false);
  assert.equal(llm.isConfigured({ GEMINI_API_KEY: 'x' }), true);
});

test('com chave: manda system prompt, histórico e pergunta; devolve o texto', async () => {
  const cap = {};
  const out = await llm.askLlm('obrigado!', [
    { from: 'assistant', text: 'Saudação inicial' },
    { from: 'user', text: 'consigo 10 flexões' },
    { from: 'assistant', text: 'Boa! Começa com 2x5.' },
  ], { env: { GEMINI_API_KEY: 'chave-teste' }, fetchImpl: mockFetch(cap, { text: 'Imagina! Bora treinar.' }) });

  assert.equal(out, 'Imagina! Bora treinar.');
  assert.match(cap.url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(cap.opts.headers['x-goog-api-key'], 'chave-teste');
  assert.match(cap.body.systemInstruction.parts[0].text, /Assistente TT/);
  assert.match(cap.body.systemInstruction.parts[0].text, /NÃO monta a ficha oficial/);
  // Saudação inicial descartada; conversa começa pelo usuário.
  assert.deepEqual(cap.body.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.equal(cap.body.contents[2].parts[0].text, 'obrigado!');
});

test('modelo trocável por GEMINI_MODEL', async () => {
  const cap = {};
  await llm.askLlm('oi', [], {
    env: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.1-flash-lite' },
    fetchImpl: mockFetch(cap),
  });
  assert.match(cap.url, /gemini-3\.1-flash-lite:generateContent$/);
});

test('erro HTTP (limite) e exceção viram null, nunca quebram', async () => {
  const cap = {};
  assert.equal(await llm.askLlm('oi', [], {
    env: { GEMINI_API_KEY: 'k' }, fetchImpl: mockFetch(cap, { ok: false }),
  }), null);
  assert.equal(await llm.askLlm('oi', [], {
    env: { GEMINI_API_KEY: 'k' },
    fetchImpl: async () => { throw new Error('rede caiu'); },
  }), null);
});

test('toContents funde turnos seguidos do mesmo papel', () => {
  const contents = llm.toContents([
    { from: 'user', text: 'a' },
    { from: 'user', text: 'b' },
  ], 'c');
  assert.equal(contents.length, 1);
  assert.equal(contents[0].parts[0].text, 'a\nb\nc');
});
