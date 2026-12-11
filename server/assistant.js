// assistant.js — Assistente TT: respostas a partir de uma base de conhecimento
// curada (server/data/assistant_kb.json) + o catálogo de exercícios do banco.
// Zero custo, sem chamadas externas, funciona offline.
//
// Ordem de decisão:
//   1. Saudação
//   2. Tópico com correspondência forte (várias palavras-chave)
//   3. Exercício do catálogo (nome mencionado na pergunta)
//   4. Grupo muscular (lista exercícios do grupo + dica)
//   5. Tópico com correspondência fraca
//   6. Fallback honesto, sugerindo o chat com o personal.

const fs = require('fs');
const path = require('path');

const kb = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'assistant_kb.json'), 'utf8'));

// Minúsculas, sem acento, sem pontuação.
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const GREETINGS = new Set(['oi', 'ola', 'hey', 'bom dia', 'boa tarde', 'boa noite', 'eae', 'eai']);

// Palavras que não ajudam a identificar um exercício.
const STOPWORDS = new Set([
  'com', 'para', 'por', 'nos', 'nas', 'dos', 'das', 'de', 'do', 'da', 'em', 'no', 'na',
  'os', 'as', 'o', 'a', 'e', 'ou', 'um', 'uma', 'ao', 'aos', 'se', 'que', 'seu', 'sua',
]);

// Peso da palavra-chave: palavras + 1 (frases valem mais que palavras soltas).
function topicScore(normQ, topic) {
  let score = 0;
  for (const kw of topic.keywords || []) {
    const nk = norm(kw);
    if (nk && normQ.includes(nk)) score += nk.split(' ').length + 1;
  }
  return score;
}

function bestTopic(normQ) {
  let best = null;
  let bestScore = 0;
  for (const t of kb.topics || []) {
    const s = topicScore(normQ, t);
    if (s > bestScore) {
      bestScore = s;
      best = t;
    }
  }
  return { topic: best, score: bestScore };
}

// Pontua um exercício pelo nome: tokens do nome presentes como palavras
// inteiras na pergunta + bônus se o nome inteiro aparecer. Desempate pelo
// menor id (o clássico vem primeiro). Palavras inteiras evitam falsos
// positivos como "glute" (de "glute-ham") casando com "glúteos".
function exerciseScore(normQ, ex) {
  const nameNorm = norm(ex.name);
  const words = new Set(normQ.split(' '));
  const tokens = nameNorm.split(' ').filter((t) => t.length > 2 && !STOPWORDS.has(t));
  let score = 0;
  for (const t of tokens) {
    if (words.has(t)) score += 1;
  }
  if (nameNorm && normQ.includes(nameNorm)) score += 3;
  return score;
}

function exercisePublic(ex) {
  return {
    id: ex.id,
    name: ex.name,
    group: ex.group_name,
    type: ex.type || null,
    videoTitle: ex.video_title || null,
    channel: ex.channel || null,
    youtubeUrl: ex.youtube_url || null,
  };
}

// Resposta principal. `queryFn` é o `query` de db.js (SELECTs com $1, $2...).
async function answer(question, queryFn) {
  const q = String(question || '').trim();
  if (!q) {
    return { answer: 'Escreva sua pergunta que eu tento ajudar. 🙂', source: 'fallback', suggestChat: false };
  }
  if (q.length > 500) {
    return { answer: 'Sua pergunta ficou muito longa. Tente resumir em uma frase que eu respondo melhor.', source: 'fallback', suggestChat: false };
  }
  const nq = norm(q);

  // 1. Saudação.
  if (GREETINGS.has(nq) || nq.startsWith('oi ') || nq.startsWith('ola ')) {
    return { answer: kb.greeting, source: 'greeting', suggestChat: false };
  }

  // 2. Tópico com correspondência forte.
  const strong = bestTopic(nq);
  if (strong.topic && strong.score >= 4) {
    return { answer: strong.topic.answer, source: 'topic', topicId: strong.topic.id, suggestChat: false };
  }

  // 3. Exercício do catálogo.
  const exercises = await queryFn(
    'SELECT id, name, group_name, type, video_title, channel, youtube_url FROM exercises ORDER BY id'
  );
  let bestEx = null;
  let bestExScore = 0;
  for (const ex of exercises) {
    const s = exerciseScore(nq, ex);
    if (s > bestExScore) {
      bestExScore = s;
      bestEx = ex;
    }
  }
  if (bestEx && bestExScore >= 1) {
    const tip = (kb.groupTips || {})[bestEx.group_name] || {};
    const variants = exercises
      .filter((e) => e.id !== bestEx.id && exerciseScore(nq, e) >= 1)
      .slice(0, 4)
      .map((e) => e.name);
    const parts = [];
    if (tip.execution) parts.push(tip.execution);
    if (tip.mistakes) parts.push(tip.mistakes);
    if (bestEx.video_title) {
      parts.push(`Vídeo na biblioteca: "${bestEx.video_title}"${bestEx.channel ? ` (${bestEx.channel})` : ''} — assista em Exercícios para ver a execução.`);
    }
    return {
      answer: parts.join('\n\n'),
      source: 'exercise',
      exercise: exercisePublic(bestEx),
      variants,
      suggestChat: false,
    };
  }

  // 4. Grupo muscular.
  const syn = kb.groupSynonyms || {};
  let group = null;
  for (const key of Object.keys(syn)) {
    if (nq.includes(key)) {
      group = syn[key];
      break;
    }
  }
  if (group) {
    const ofGroup = exercises.filter((e) => e.group_name === group).slice(0, 4);
    const tip = (kb.groupTips || {})[group] || {};
    const parts = [`Na biblioteca tem estes exercícios de ${group}: ${ofGroup.map((e) => e.name).join(', ')}.`];
    if (tip.execution) parts.push(tip.execution);
    if (tip.mistakes) parts.push(tip.mistakes);
    return {
      answer: parts.join('\n\n'),
      source: 'group',
      group,
      variants: ofGroup.map((e) => e.name),
      suggestChat: false,
    };
  }

  // 5. Tópico com correspondência fraca.
  if (strong.topic && strong.score >= 2) {
    return { answer: strong.topic.answer, source: 'topic', topicId: strong.topic.id, suggestChat: false };
  }

  // 6. Fallback honesto.
  return { answer: kb.fallback, source: 'fallback', suggestChat: true };
}

module.exports = { answer, greeting: kb.greeting };
