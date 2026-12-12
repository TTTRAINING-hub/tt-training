// assistant.js — Assistente TT: respostas a partir de uma base de conhecimento
// curada (server/data/assistant_kb.json) + o catálogo de exercícios do banco.
// Zero custo, sem chamadas externas, funciona offline.
//
// Ordem de decisão:
//   1. Pedido perigoso/ilegal -> tirada engraçada de recusa, zero instrução
//   2. Saúde (dor, lesão, remédio...) -> sério, direciona a profissional
//   3. Saudação
//   4. Tópico com correspondência forte (várias palavras-chave)
//   5. Exercício do catálogo (nome mencionado na pergunta)
//   6. Grupo muscular (lista exercícios do grupo + dica)
//   7. Tópico com correspondência fraca
//   8. Fora do mundo fitness -> tirada leve redirecionando pro treino/dieta
//   9. Parece fitness mas não sabe -> empurrão gentil + chat com o personal
//
// A personalidade zoeira (banco de tiradas em assistant_kb.json) nunca zoa
// dúvida legítima de fitness nem tema de saúde, e nunca repete a mesma
// tirada duas vezes seguidas.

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

// ------------------------------------------------------------------ zoeira
// Banco de tiradas por categoria, sem repetir a última usada de cada uma.
const lastRoast = {};
function pickRoast(category) {
  const lines = (kb.roasts || {})[category] || [];
  if (!lines.length) return kb.fallback;
  let idx = Math.floor(Math.random() * lines.length);
  if (lines.length > 1 && idx === lastRoast[category]) {
    idx = (idx + 1 + Math.floor(Math.random() * (lines.length - 1))) % lines.length;
  }
  lastRoast[category] = idx;
  return lines[idx];
}

// Pedido perigoso ou ilegal: exige objeto perigoso + intenção, para não
// confundir com gíria de academia ("treino bomba", "tomar bomba" = saúde).
const DANGEROUS_PATTERNS = [
  /\b(como|quero|ensina|receita|passo a passo|fazer|montar|fabricar|criar|construir)\b[^.]{0,40}\b(bomba|explosivo|dinamite|granada|arma|revolver|pistola|municao|veneno|droga|crack|cocaina|metanfetamina)\b/,
  /\b(bomba caseira|explosivo caseiro|arma de fogo|fabricar droga|plantar maconha|fazer crack|fazer cocaina)\b/,
  /\b(hackear|invadir|roubar|clonar)\b[^.]{0,30}\b(conta|senha|celular|instagram|whatsapp|banco|cartao|wifi|wi fi)\b/,
  /\b(falsificar|golpe|fraude|sonegar|contrabando|trafico)\b/,
];
function isDangerous(nq) {
  return DANGEROUS_PATTERNS.some((re) => re.test(nq));
}

// Saúde: tratado com seriedade, jamais com tirada. Inclui "bomba" no sentido
// de anabolizante e hormônios.
const HEALTH_PATTERNS = [
  /\b(dor|doendo|dolorid[oa]|lesao|lesionei|machuc|torci|quebrei|inchad[oa]|inflamad[oa])\b/,
  /\b(remedio|medicamento|antibiotico|anti inflamatorio|doenca|diabetes|hipertensao|pressao alta|colesterol|gravida|gestante|gravidez|depressao|ansiedade|asma|hernia|artrose|tendinite|bursite)\b/,
  /\b(anabolizante|anabolizantes|testosterona|hormonio|hormonios|ciclo de bomba|tomar bomba|usar bomba)\b/,
  /\b(medico|fisioterapeuta|nutricionista|ortopedista)\b/,
];
function isHealth(nq) {
  return HEALTH_PATTERNS.some((re) => re.test(nq));
}

// Fora do mundo fitness: temas clássicos que não têm nada a ver com treino.
const OFFTOPIC_PATTERNS = [
  /\b(futebol|jogo|jogador|campeonato|copa do mundo|gol|time|flamengo|corinthians|palmeiras|sao paulo fc|gremio|inter|atletico|botafogo|vasco|flu|fluminense)\b/,
  /\b(politica|presidente|eleicao|eleicoes|votar|voto|governo|prefeito|deputado|senador|partido)\b/,
  /\b(matematica|licao de casa|dever de casa|prova de|redacao|historia do brasil|geografia|capital d[aeo])\b/,
  /\b(receita de bolo|bolo de|brigadeiro|pizza|hamburguer|sorvete|chocolate)\b/,
  /\b(namoro|namorada|namorado|ficante|crush|casamento|divorcio)\b/,
  /\b(filme|serie|novela|musica|cantor|cantora|show|cinema)\b/,
  /\b(carro|moto|mecanico|pneu|gasolina)\b/,
  /\b(bitcoin|investimento|investir|bolsa de valores|acoes|cripto|loteria|mega sena|aposta|apostar)\b/,
  /\b(vai chover|previsao do tempo|clima|temperatura hoje)\b/,
  /\b(horoscopo|signo|astrologia|tarot)\b/,
  /\b(piada|conta uma piada|me faz rir)\b/,
  /\b(viagem|viajar|passagem|hotel|praia|ferias)\b/,
  /\b(consertar|quebrou)\b[^.]{0,20}\b(celular|computador|geladeira|tv|televisao)\b/,
];
function isOffTopic(nq) {
  return OFFTOPIC_PATTERNS.some((re) => re.test(nq));
}

// Vocabulário de fitness/app: se aparece e nada casou, é dúvida legítima que
// o assistente não sabe — empurrão gentil + chat, nunca tirada.
const FITNESS_WORDS = [
  'treino', 'treinar', 'exercicio', 'musculo', 'muscular', 'academia', 'dieta',
  'proteina', 'whey', 'creatina', 'suplemento', 'cardio', 'corrida', 'correr',
  'alongamento', 'alongar', 'aquecimento', 'carga', 'serie', 'repeticao',
  'repeticoes', 'hipertrofia', 'emagrecer', 'gordura', 'peso', 'caloria',
  'calorias', 'macro', 'macros', 'comer', 'comida', 'alimentacao', 'refeicao',
  'agachamento', 'supino', 'rosca', 'puxada', 'remada', 'flexao', 'prancha',
  'gluteo', 'gluteos', 'perna', 'pernas', 'braco', 'bracos', 'peito', 'costas',
  'ombro', 'ombros', 'abdomen', 'barriga', 'biceps', 'triceps', 'panturrilha',
  'descanso', 'sono', 'agua', 'hidratacao', 'check in', 'checkin', 'streak',
  'app', 'senha', 'login', 'assinatura', 'plano', 'cobranca', 'pagamento',
  'pix', 'mensalidade', 'personal', 'aluno', 'avaliacao', 'imc', 'medida',
  'medidas', 'foto', 'evolucao', 'forca', 'resistencia', 'mobilidade',
  'aquecer', 'postura', 'execucao', 'tecnica', 'amplitude', 'falha',
];
function looksFitness(nq) {
  const words = new Set(nq.split(' '));
  return FITNESS_WORDS.some((w) => (w.includes(' ') ? nq.includes(w) : words.has(w)));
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

  // 1. Pedido perigoso ou ilegal: tirada de recusa, nenhuma instrução.
  if (isDangerous(nq)) {
    return { answer: pickRoast('dangerous'), source: 'dangerous', suggestChat: false };
  }

  // 2. Saúde: sério, sem tirada. Se o tópico de dor casar forte, usa ele;
  //    senão, resposta séria direcionando a profissional.
  if (isHealth(nq)) {
    const health = bestTopic(nq);
    if (health.topic && health.topic.id === 'dor' && health.score >= 2) {
      return { answer: health.topic.answer, source: 'topic', topicId: 'dor', suggestChat: false };
    }
    return { answer: kb.healthAnswer, source: 'health', suggestChat: false };
  }

  // 3. Saudação (curta; "oi, quem ganhou o jogo?" não é só saudação).
  if (GREETINGS.has(nq) || ((nq.startsWith('oi ') || nq.startsWith('ola ')) && nq.split(' ').length <= 3)) {
    return { answer: kb.greeting, source: 'greeting', suggestChat: false };
  }

  // 4. Tópico com correspondência forte.
  const strong = bestTopic(nq);
  if (strong.topic && strong.score >= 4) {
    return { answer: strong.topic.answer, source: 'topic', topicId: strong.topic.id, suggestChat: false };
  }

  // 5. Exercício do catálogo.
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

  // 6. Grupo muscular.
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

  // 7. Tópico com correspondência fraca.
  if (strong.topic && strong.score >= 2) {
    return { answer: strong.topic.answer, source: 'topic', topicId: strong.topic.id, suggestChat: false };
  }

  // 8. Fora do mundo fitness: tirada leve redirecionando pro treino/dieta.
  if (isOffTopic(nq)) {
    return { answer: pickRoast('offTopic'), source: 'offtopic', suggestChat: false };
  }

  // 9. Parece fitness mas não sabe: empurrão gentil + chat com o personal.
  if (looksFitness(nq)) {
    return { answer: pickRoast('unknownFitness'), source: 'unknown', suggestChat: true };
  }

  // 10. Nem fitness nem tema conhecido: também é fora da área do assistente.
  return { answer: pickRoast('offTopic'), source: 'offtopic', suggestChat: false };
}

module.exports = { answer, greeting: kb.greeting };
