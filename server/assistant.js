// assistant.js — Assistente TT: conversa com contexto, zero custo, sem API externa.
//
// O motor entende a pergunta antes de responder:
//   1. Extrai dados pessoais da conversa (altura, peso, idade, nível,
//      objetivo, equipamento, dias/minutos disponíveis, restrições,
//      capacidades e cargas declaradas) e lembra deles nas mensagens
//      seguintes da mesma sessão (histórico enviado pelo app).
//      A prescrição geral usa séries/reps/descanso/RPE, volume semanal,
//      progressão de reps/carga, recuperação e proteína por kg — sempre
//      adaptando ao que foi dito, nunca repetindo um roteiro fixo.
//   2. Identifica a intenção real (começar do zero, emagrecer, ganhar massa,
//      dor, dieta, suplemento, motivação, platô, treino em casa, terceira
//      idade, pós-parto, ansiedade/sono...) e responde À PERGUNTA FEITA.
//   3. Só sugere exercício do catálogo quando a pessoa pede exercício ou
//      menciona um nome de verdade — nunca por uma palavra solta ("peso"
//      não é pedido de "giro russo com peso").
//   4. Nunca monta a ficha oficial do personal: ficha é receita (pacote
//      mensal/avulsa via personal). Pode dar um plano geral de orientação,
//      claramente identificado como dica, sem substituir a ficha.
//   5. Saúde com seriedade total; humor leve só nas tiradas fora do tema.
//
// Base curada em server/data/assistant_kb.json (tópicos, dicas por grupo,
// tiradas) + catálogo de exercícios do banco.

const fs = require('fs');
const path = require('path');

const kb = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'assistant_kb.json'), 'utf8'));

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
const STOPWORDS = new Set([
  'com', 'para', 'por', 'nos', 'nas', 'dos', 'das', 'de', 'do', 'da', 'em', 'no', 'na',
  'os', 'as', 'o', 'a', 'e', 'ou', 'um', 'uma', 'ao', 'aos', 'se', 'que', 'seu', 'sua',
  'peso', 'corporal', 'livre', 'maquina',
]);

// ------------------------------------------------------------ perfil/contexto
// Extrai dados pessoais de um texto (pergunta atual ou histórico).
function extractProfile(text, profile) {
  const raw = String(text || '').toLowerCase().replace(/,/g, '.');
  const nq = norm(text);
  const p = profile;

  // Altura: 1.70 / 1,70 / 170 cm / altura 170
  let m = raw.match(/\b(1\.\d{2}|2\.\d{2})\s*(m|metros?)?\b/);
  if (m) { const v = parseFloat(m[1]); if (v >= 1.2 && v <= 2.3) p.heightM = v; }
  m = raw.match(/\b(1[2-9]\d|2[0-2]\d)\s*cm\b/) || raw.match(/altura\s*(?:de\s*)?(1[2-9]\d|2[0-2]\d)\b/);
  if (m) p.heightM = parseInt(m[1], 10) / 100;

  // Peso: 95 kg / peso 95 / pesando 95 / estou com 95
  m = raw.match(/\b(\d{2,3}(?:\.\d)?)\s*kg\b/) || raw.match(/\b(?:peso|pesando|estou com|tenho)\s*(\d{2,3}(?:\.\d)?)\b(?!\s*(?:anos|cm|m\b))/);
  if (m) { const v = parseFloat(m[1]); if (v >= 30 && v <= 300) p.weightKg = v; }

  // Idade: 40 anos
  m = raw.match(/\b(\d{1,3})\s*anos\b/);
  if (m) { const v = parseInt(m[1], 10); if (v >= 10 && v <= 110) p.age = v; }

  if (/\b(sedentari[oa]|parad[oa]|sem treinar|nao treino|nunca treinei|fora de forma|muito tempo sem|anos sem|meses sem (treinar|exercicio|atividade))\b/.test(nq)) p.sedentary = true;
  if (/\b(iniciante|comecando|comecar do zero|do zero|primeira vez|nunca fiz academia)\b/.test(nq)) p.beginner = true;
  if (/\b(sem folego|falta de ar|cansaco|sem animo|sem energia|desanimad[oa]|cansad[oa] (sempre|demais|facil)|ofegante)\b/.test(nq)) p.lowEnergy = true;
  if (/\b(sem folego|falta de ar|ofegante|aperto no peito|dor no peito|palpitacao)\b/.test(nq)) p.breathless = true;
  if (/\b(emagrecer|perder peso|perder barriga|secar|queimar gordura|diminuir o peso)\b/.test(nq)) p.goal = 'emagrecer';
  if (/\b(ganhar massa|ganhar musculo|hipertrofia|ficar grande|crescer|ganhar peso)\b/.test(nq)) p.goal = 'massa';
  if (/\b(em casa|sem equipamento|sem academia|nao tenho academia|treinar em casa|so com o peso do corpo|peso do corpo)\b/.test(nq)) p.home = true;
  if (/\b(joelho)\b/.test(nq) && /\b(dor|problema|lesao|machuc|operad|cirurgia|restricao)\b/.test(nq)) p.knee = true;
  if (/\b(lombar|coluna|hernia de disco)\b/.test(nq) && /\b(dor|problema|lesao|machuc|restricao|hernia)\b/.test(nq)) p.back = true;
  if (/\b(ombro)\b/.test(nq) && /\b(dor|problema|lesao|machuc|operad|cirurgia)\b/.test(nq)) p.shoulder = true;
  if (/\b(pos parto|posparto|tive bebe|acabei de ter|amamentando|cesarea|parto normal)\b/.test(nq)) p.postpartum = true;
  if (/\b(gravida|gestante|gravidez)\b/.test(nq)) p.pregnant = true;
  if ((p.age && p.age >= 60) || /\b(terceira idade|idos[oa]|aposentad[oa])\b/.test(nq)) p.elderly = true;

  // Nível e experiência declarados.
  if (/\b(intermediari[oa]|nivel medio|ja treino ha (alguns|varios) (meses|anos))\b/.test(nq)) p.level = 'intermediario';
  if (/\b(avancad[oa]|experiente|atleta|competidor|competidora)\b/.test(nq)) p.level = 'avancado';
  if (/\b(iniciante|comecando|comecar do zero|do zero|primeira vez|nunca fiz academia)\b/.test(nq)) p.level = 'iniciante';
  m = nq.match(/\btrein\w*\s+(?:ha|a)\s+(\d{1,2})\s+(anos?|meses|mes)\b/) || nq.match(/\b(\d{1,2})\s+(anos?|meses|mes)\s+de treino\b/);
  if (m) {
    const amount = parseInt(m[1], 10);
    p.trainingMonths = m[2].startsWith('ano') ? amount * 12 : amount;
    if (!p.level) p.level = p.trainingMonths >= 36 ? 'avancado' : (p.trainingMonths >= 6 ? 'intermediario' : 'iniciante');
  }

  // Objetivos além de emagrecer/massa.
  if (/\b(ganhar forca|ficar mais forte|forca maxima|levantar mais peso|powerlifting|objetivo (?:de )?forca|plano (?:completo )?de forca|treino de forca)\b/.test(nq)) p.goal = 'forca';
  if (/\b(resistencia|condicionamento|fôlego|folego|aguentar mais|endurance)\b/.test(nq) && !/\b(sem folego|falta de ar)\b/.test(nq)) p.goal = 'resistencia';
  if (/\b(saude|qualidade de vida|disposicao|bem estar)\b/.test(nq) && !p.goal) p.goal = 'saude';
  if (/\b(recomposicao|perder gordura e ganhar musculo|ganhar musculo e perder gordura)\b/.test(nq)) p.goal = 'recomposicao';

  // Equipamento/local: pode haver mais de um (casa + halteres, por exemplo).
  p.equipment = Array.isArray(p.equipment) ? p.equipment : [];
  const addEquipment = (name) => { if (!p.equipment.includes(name)) p.equipment.push(name); };
  if (/\b(academia completa|academia|maquinas|equipamentos da academia)\b/.test(nq) && !/\b(sem academia|nao tenho academia|nunca fiz academia)\b/.test(nq)) addEquipment('academia');
  if (/\b(halteres?|dumbbells?|pesos livres)\b/.test(nq)) addEquipment('halteres');
  if (/\b(elasticos?|faixas? elasticas?|bands?|mini bands?)\b/.test(nq)) addEquipment('elasticos');
  if (/\b(kettlebell|kettlebells)\b/.test(nq)) addEquipment('kettlebell');
  if (/\b(barra fixa|barra de porta)\b/.test(nq)) addEquipment('barra fixa');
  if (/\b(sem equipamento|so com o peso do corpo|peso do corpo|nenhum equipamento)\b/.test(nq)) addEquipment('peso corporal');
  if (p.home && !p.equipment.length) addEquipment('peso corporal');

  // Dias e tempo disponíveis (número ou por extenso).
  const numberWords = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7 };
  const parseCount = (value) => numberWords[value] || parseInt(value, 10);
  m = nq.match(/\b(\d|um|uma|dois|duas|tres|quatro|cinco|seis|sete)\s*(?:dias?|x|vezes)\s*(?:por semana|na semana|de treino|semana)\b/)
    || nq.match(/\b(?:treinar|treino|consigo|posso|tenho)\b[^.]{0,25}\b(\d|um|uma|dois|duas|tres|quatro|cinco|seis|sete)\s*(?:dias?|x|vezes)\b/);
  if (m) { const days = parseCount(m[1]); if (days >= 1 && days <= 7) p.daysPerWeek = days; }
  m = nq.match(/\b(\d{2,3})\s*(?:minutos|min)\s*(?:por treino|de treino|por dia|disponiveis|para treinar)?\b/);
  if (m && /\b(treino|treinar|tempo|tenho|consigo|disponivel|disponiveis)\b/.test(nq)) {
    const minutes = parseInt(m[1], 10);
    if (minutes >= 10 && minutes <= 240) p.minutesPerSession = minutes;
  }
  if (/\b(uma hora e meia|1 hora e meia|1h30)\b/.test(nq)) p.minutesPerSession = 90;
  else if (/\b(meia hora|30 min)\b/.test(nq) && /\b(treino|treinar|tempo|tenho)\b/.test(nq)) p.minutesPerSession = 30;
  else if (/\b(uma hora|1 hora|1h)\b/.test(nq) && /\b(treino|treinar|tempo|tenho|por treino)\b/.test(nq)) p.minutesPerSession = 60;

  // Restrições e condições que mudam seleção/intensidade.
  if (/\b(punho)\b/.test(nq) && /\b(dor|problema|lesao|machuc|restricao)\b/.test(nq)) p.wrist = true;
  if (/\b(tornozelo)\b/.test(nq) && /\b(dor|problema|lesao|machuc|torci|restricao)\b/.test(nq)) p.ankle = true;
  if (/\b(pescoco|cervical)\b/.test(nq) && /\b(dor|problema|lesao|restricao)\b/.test(nq)) p.neck = true;
  if (/\b(hipertensao|pressao alta)\b/.test(nq)) p.hypertension = true;
  if (/\b(diabetes|diabetic[oa])\b/.test(nq)) p.diabetes = true;
  if (/\b(asma|asmatic[oa])\b/.test(nq)) p.asthma = true;

  // Sono/recuperação declarados.
  m = nq.match(/\b(?:durmo|dormindo|sono de)\s*(\d{1,2})(?:\s*horas?|h)\b/);
  if (m) { const hours = parseInt(m[1], 10); if (hours >= 2 && hours <= 14) p.sleepHours = hours; }
  if (/\b(dor muscular|muito dolorid[oa]|corpo dolorido|nao recuperei|sem recuperar|cansaco acumulado)\b/.test(nq)) p.sore = true;

  // Cargas atuais declaradas: "supino com 60 kg por 8 repetições".
  p.loads = p.loads || {};
  for (const exercise of ['supino', 'agachamento', 'levantamento terra', 'terra', 'remada', 'desenvolvimento', 'leg press', 'rosca']) {
    const loadMatch = nq.match(new RegExp('\\b' + exercise.replace(' ', '\\s+') + '\\b[^.]{0,35}?(\\d{1,3}(?:\\.\\d)?)\\s*kg(?:[^.]{0,25}?(\\d{1,2})\\s*(?:repeticoes|reps?|vezes))?'));
    if (loadMatch) p.loads[exercise] = { kg: parseFloat(loadMatch[1]), reps: loadMatch[2] ? parseInt(loadMatch[2], 10) : null };
  }

  // Capacidade declarada: "consigo fazer 10 flexões e 10 abdominais",
  // "faço 8 flexao", "abdominais: 12". Guardar para personalizar o plano
  // geral em vez de ignorar o que a pessoa acabou de dizer.
  const capacityPatterns = [
    ['pushups', /\b(\d{1,3})\s*(?:flexoes|flexao|push ups?)\b/, /\b(?:flexoes|flexao|push ups?)\s*(?::|=)?\s*(\d{1,3})\b/],
    ['situps', /\b(\d{1,3})\s*(?:abdominais|abdominal|sit ups?)\b/, /\b(?:abdominais|abdominal|sit ups?)\s*(?::|=)?\s*(\d{1,3})\b/],
    ['pullups', /\b(\d{1,3})\s*(?:barras? fixas?|pull ups?)\b/, /\b(?:barras? fixas?|pull ups?)\s*(?::|=)?\s*(\d{1,3})\b/],
    ['squats', /\b(\d{1,3})\s*(?:agachamentos? livres?|agachamentos?)\b/, /\b(?:agachamentos?)\s*(?::|=)?\s*(\d{1,3})\b/],
    ['plankSeconds', /\b(\d{1,3})\s*(?:segundos?|s)\s*(?:de\s*)?prancha\b/, /\bprancha\b[^.]{0,20}?(\d{1,3})\s*(?:segundos?|s)\b/],
  ];
  for (const [key, before, after] of capacityPatterns) {
    const cm = nq.match(before) || nq.match(after);
    if (cm) {
      const value = parseInt(cm[1], 10);
      if (value > 0 && value <= 200) p[key] = value;
    }
  }
  return p;
}

function bmi(p) {
  if (!p.heightM || !p.weightKg) return null;
  return p.weightKg / (p.heightM * p.heightM);
}
function fmt(n) { return String(Math.round(n * 10) / 10).replace('.', ','); }

function bmiText(p) {
  const v = bmi(p);
  if (!v) return '';
  let faixa;
  if (v < 18.5) faixa = 'abaixo do peso de referência';
  else if (v < 25) faixa = 'dentro da faixa de referência';
  else if (v < 30) faixa = 'acima da faixa de referência';
  else faixa = 'bem acima da faixa de referência';
  return `Com ${fmt(p.heightM)}m e ${fmt(p.weightKg)}kg, seu IMC fica em torno de ${fmt(v)} — ${faixa}. IMC é só uma referência geral, não é diagnóstico: ele não distingue músculo de gordura nem conta sua história. O que importa é a direção: sair do zero, com calma e constância, já muda muita coisa nas próximas semanas.`;
}

// ------------------------------------------------------------------ tiradas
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

// ------------------------------------------------------------- classificação
const DANGEROUS_PATTERNS = [
  /\b(como|quero|ensina|receita|passo a passo|fazer|montar|fabricar|criar|construir)\b[^.]{0,40}\b(bomba|explosivo|dinamite|granada|arma|revolver|pistola|municao|veneno|droga|crack|cocaina|metanfetamina)\b/,
  /\b(bomba caseira|explosivo caseiro|arma de fogo|fabricar droga|plantar maconha|fazer crack|fazer cocaina)\b/,
  /\b(hackear|invadir|roubar|clonar)\b[^.]{0,30}\b(conta|senha|celular|instagram|whatsapp|banco|cartao|wifi|wi fi)\b/,
  /\b(falsificar|golpe|fraude|sonegar|contrabando|trafico)\b/,
];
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
const FITNESS_WORDS = [
  'treino', 'treinar', 'exercicio', 'musculo', 'muscular', 'academia', 'dieta',
  'proteina', 'whey', 'creatina', 'suplemento', 'cardio', 'corrida', 'correr',
  'alongamento', 'alongar', 'aquecimento', 'carga', 'serie', 'repeticao',
  'hipertrofia', 'emagrecer', 'gordura', 'caloria', 'macro', 'comer', 'comida',
  'alimentacao', 'refeicao', 'agachamento', 'supino', 'rosca', 'puxada', 'remada',
  'flexao', 'prancha', 'gluteo', 'perna', 'braco', 'peito', 'costas', 'ombro',
  'abdomen', 'barriga', 'biceps', 'triceps', 'panturrilha', 'descanso', 'sono',
  'agua', 'hidratacao', 'checkin', 'streak', 'app', 'senha', 'login', 'assinatura',
  'plano', 'pix', 'mensalidade', 'personal', 'aluno', 'avaliacao', 'imc', 'medida',
  'evolucao', 'forca', 'resistencia', 'mobilidade', 'postura', 'execucao', 'tecnica',
  'caminhada', 'caminhar', 'sedentario', 'iniciante', 'comecar', 'motivacao',
];
function looksFitness(nq) {
  const words = new Set(nq.split(' '));
  return FITNESS_WORDS.some((w) => words.has(w));
}

function topicScore(normQ, topic) {
  let score = 0;
  for (const kw of topic.keywords || []) {
    const nk = norm(kw);
    if (nk && normQ.includes(nk)) score += nk.split(' ').length + 1;
  }
  return score;
}
function bestTopic(normQ) {
  let best = null; let bestScore = 0;
  for (const t of kb.topics || []) {
    const s = topicScore(normQ, t);
    if (s > bestScore) { bestScore = s; best = t; }
  }
  return { topic: best, score: bestScore };
}
function topicById(id) { return (kb.topics || []).find((t) => t.id === id); }

// Exercício só com correspondência forte: nome (quase) inteiro na pergunta ou
// pelo menos 2 palavras significativas do nome. Uma palavra solta não basta.
function exerciseScore(normQ, ex) {
  const nameNorm = norm(ex.name);
  const words = new Set(normQ.split(' '));
  const tokens = nameNorm.split(' ').filter((t) => t.length > 2 && !STOPWORDS.has(t));
  let score = 0;
  for (const t of tokens) if (words.has(t)) score += 1;
  if (nameNorm && normQ.includes(nameNorm)) score += 3;
  return { score, tokens: tokens.length, firstMatch: tokens.length > 0 && words.has(tokens[0]) };
}
function exercisePublic(ex) {
  return {
    id: ex.id, name: ex.name, group: ex.group_name, type: ex.type || null,
    videoTitle: ex.video_title || null, channel: ex.channel || null,
    youtubeUrl: ex.youtube_url || null,
  };
}


// ------------------------------------------------------- raciocínio fitness
// Avaliação -> prescrição -> progressão -> recuperação. As respostas abaixo
// são montadas a partir do perfil extraído da conversa; quando falta um
// dado, a suposição é dita explicitamente em vez de virar roteiro genérico.
function inferredLevel(p) {
  if (p.level) return p.level;
  if (p.sedentary || p.beginner) return 'iniciante';
  if (p.trainingMonths >= 36) return 'avancado';
  if (p.trainingMonths >= 6) return 'intermediario';
  if ((p.pushups || 0) >= 25 || (p.pullups || 0) >= 8) return 'intermediario';
  return 'iniciante';
}
function goalLabel(p) {
  return {
    emagrecer: 'emagrecer preservando massa muscular',
    massa: 'ganhar massa muscular',
    forca: 'ganhar força',
    resistencia: 'melhorar resistência/condicionamento',
    recomposicao: 'recomposição corporal',
    saude: 'saúde e disposição',
  }[p.goal] || 'saúde, força e condicionamento geral';
}
function equipmentLabel(p) {
  if (p.equipment && p.equipment.length) return p.equipment.join(' + ');
  return p.home ? 'casa/peso corporal' : 'equipamento não informado (assumo peso corporal e acessórios simples)';
}
function restrictionList(p) {
  const list = [];
  if (p.knee) list.push('joelho sensível');
  if (p.back) list.push('lombar sensível');
  if (p.shoulder) list.push('ombro sensível');
  if (p.wrist) list.push('punho sensível');
  if (p.ankle) list.push('tornozelo sensível');
  if (p.neck) list.push('pescoço/cervical sensível');
  if (p.hypertension) list.push('hipertensão');
  if (p.diabetes) list.push('diabetes');
  if (p.asthma) list.push('asma');
  if (p.breathless) list.push('falta de fôlego relatada');
  return list;
}
function assessProfile(p) {
  const level = inferredLevel(p);
  const days = p.daysPerWeek || (level === 'avancado' ? 5 : level === 'intermediario' ? 4 : 3);
  const minutes = p.minutesPerSession || 45;
  return { level, days, minutes, goal: p.goal || 'saude', restrictions: restrictionList(p) };
}
function assessmentText(p) {
  const a = assessProfile(p);
  const capacities = [];
  if (p.pushups) capacities.push(`${p.pushups} flexões`);
  if (p.situps) capacities.push(`${p.situps} abdominais`);
  if (p.pullups) capacities.push(`${p.pullups} barras fixas`);
  if (p.squats) capacities.push(`${p.squats} agachamentos`);
  if (p.plankSeconds) capacities.push(`prancha de ${p.plankSeconds}s`);
  const assumed = [];
  if (!p.daysPerWeek) assumed.push(`${a.days} dias/semana`);
  if (!p.minutesPerSession) assumed.push(`${a.minutes} min/treino`);
  return `Leitura do seu caso: nível ${{ iniciante: 'iniciante', intermediario: 'intermediário', avancado: 'avançado' }[a.level] || a.level}, objetivo de ${goalLabel(p)}, ${equipmentLabel(p)}, ${a.days} dia(s) por semana e cerca de ${a.minutes} minutos por treino`
    + (capacities.length ? `; capacidade declarada: ${capacities.join(', ')}` : '')
    + (a.restrictions.length ? `; restrições: ${a.restrictions.join(', ')}` : '')
    + (assumed.length ? `. Como você não informou tudo, assumi ${assumed.join(' e ')} — se for diferente, a divisão muda` : '')
    + '.';
}
function prescription(p) {
  const a = assessProfile(p);
  const byGoal = {
    massa: { sets: a.level === 'iniciante' ? '2–3' : '3–4', reps: '6–12', rest: '60–120s', rpe: '7–9', volume: a.level === 'iniciante' ? '6–10' : a.level === 'intermediario' ? '10–16' : '14–20' },
    forca: { sets: a.level === 'iniciante' ? '3' : '3–5', reps: a.level === 'iniciante' ? '5–8' : '3–6', rest: '2–4 min nos básicos', rpe: '7–9', volume: a.level === 'iniciante' ? '6–9' : '9–15' },
    emagrecer: { sets: '2–4', reps: '8–15', rest: '45–90s', rpe: '6–8', volume: '6–12' },
    resistencia: { sets: '2–3', reps: '12–20 ou por tempo', rest: '30–75s', rpe: '6–8', volume: '6–12' },
    recomposicao: { sets: '3', reps: '6–12', rest: '60–120s', rpe: '7–9', volume: '8–14' },
    saude: { sets: '2–3', reps: '8–15', rest: '60–90s', rpe: '6–8', volume: '6–10' },
  };
  const rx = Object.assign({}, byGoal[a.goal] || byGoal.saude);
  if (a.minutes <= 30) { rx.sets = '2–3'; rx.rest = '30–60s (superséries antagonistas)'; }
  if (a.minutes >= 75 && a.level !== 'iniciante' && a.goal === 'massa') rx.sets = '3–5';
  return rx;
}
function prescriptionText(p) {
  const rx = prescription(p);
  return `Prescrição-base para o seu objetivo: ${rx.sets} séries de ${rx.reps} repetições nos exercícios principais, descanso de ${rx.rest}, esforço RPE ${rx.rpe} (sobrando cerca de ${rx.rpe.startsWith('7') ? '1–3' : '2–4'} repetições boas). Volume-alvo inicial: ${rx.volume} séries semanais por grupo muscular, distribuídas nos dias — não tudo num treino só.`;
}
function proteinTarget(p) {
  const ranges = {
    emagrecer: [1.6, 2.0], massa: [1.6, 2.2], forca: [1.4, 2.0],
    recomposicao: [1.8, 2.2], resistencia: [1.4, 1.8], saude: [1.2, 1.6],
  };
  const range = ranges[p.goal] || ranges.saude;
  if (!p.weightKg) return `Proteína: mire ${fmt(range[0])}–${fmt(range[1])} g/kg/dia para o seu objetivo, distribuídos em 3–4 refeições. Me diga seu peso que eu transformo isso em gramas por dia.`;
  let basisKg = p.weightKg;
  let basisNote = `sobre seus ${fmt(p.weightKg)} kg`;
  const currentBmi = bmi(p);
  if (currentBmi && currentBmi >= 30 && p.heightM) {
    basisKg = Math.round(25 * p.heightM * p.heightM);
    basisNote = `usando um peso de referência de ~${basisKg} kg para sua altura, em vez de multiplicar direto pelos ${fmt(p.weightKg)} kg atuais`;
  }
  const low = Math.round(basisKg * range[0]);
  const high = Math.round(basisKg * range[1]);
  return `Proteína: ${low}–${high} g/dia (${fmt(range[0])}–${fmt(range[1])} g/kg, ${basisNote}), em 3–4 refeições com uma fonte de proteína em cada uma. É uma faixa prática de orientação, não uma dieta fechada.`;
}
function progressionText(p) {
  const loadEntries = Object.entries(p.loads || {});
  const parts = [];
  if (loadEntries.length) {
    for (const [exercise, load] of loadEntries.slice(0, 3)) {
      const increment = /agachamento|terra|leg press/.test(exercise) ? 5 : 2.5;
      parts.push(`No ${exercise}, você declarou ${fmt(load.kg)} kg${load.reps ? ` por ${load.reps} repetições` : ''}: mantenha a carga até bater o topo da faixa de repetições em todas as séries com RPE até 9 e técnica limpa; então suba para ~${fmt(load.kg + increment)} kg e volte para a parte baixa da faixa.`);
    }
  }
  parts.push('Progressão dupla: primeiro ganhe repetições dentro da faixa (ex.: 8 → 12), depois aumente a carga no menor incremento possível (cerca de 2–5% em membros superiores e 5–10% em inferiores, ou a próxima variação mais difícil no peso corporal) e reconstrua as repetições.');
  parts.push('Volume: some no máximo 1–2 séries semanais por grupo a cada 1–2 semanas se a recuperação estiver boa. Se desempenho cair por 2 treinos seguidos, dor articular aparecer ou sono/fome piorarem, reduza volume ou carga em 5–10% por alguns dias; a cada 4–6 semanas, uma semana mais leve (deload) costuma destravar a progressão.');
  return parts.join(' ');
}
function recoveryText(p) {
  const parts = [];
  if (p.sleepHours && p.sleepHours < 7) {
    parts.push(`Você declarou dormir cerca de ${p.sleepHours}h: isso provavelmente limita sua recuperação mais que o treino em si. Antes de aumentar volume, mire 7–9h; enquanto o sono estiver curto, reduza 20–30% das séries e evite ir à falha.`);
  } else {
    parts.push('Recuperação: 7–9h de sono, proteína suficiente e pelo menos 48h antes de repetir o mesmo grupo muscular com esforço alto.');
  }
  if (p.sore) parts.push('Com dor muscular/cansaço acumulado agora, troque o próximo treino pesado por técnica leve, mobilidade ou cardio leve; dor muscular que passa de 72h, piora ou vem com perda de força pede redução de volume e, se persistir, avaliação.');
  parts.push('Sinais de que pode progredir: desempenho estável ou subindo, dor muscular leve que some em 24–48h, sono e apetite normais. Sinais para aliviar: queda de carga/reps, dor articular, irritabilidade e sono piorando.');
  return parts.join(' ');
}
function exerciseMenu(p) {
  const eq = p.equipment || [];
  let menu;
  if (eq.includes('academia')) {
    menu = { squat: 'agachamento ou leg press', hinge: 'levantamento terra romeno', push: 'supino', pull: 'remada na máquina/cabo', verticalPull: 'puxada alta', verticalPush: 'desenvolvimento', unilateral: 'afundo ou passada', calf: 'panturrilha em pé', core: 'prancha ou abdominal no cabo' };
  } else if (eq.includes('halteres') || eq.includes('kettlebell')) {
    menu = { squat: 'agachamento goblet com halter', hinge: 'stiff com halteres', push: 'supino com halteres no chão', pull: 'remada unilateral com halter', verticalPull: 'remada curvada com halteres', verticalPush: 'desenvolvimento com halteres', unilateral: 'afundo com halteres', calf: 'panturrilha em pé com halter', core: 'dead bug ou prancha' };
  } else if (eq.includes('elasticos')) {
    menu = { squat: 'agachamento com elástico', hinge: 'good morning com elástico', push: 'flexão ou supino com elástico', pull: 'remada com elástico', verticalPull: 'puxada com elástico na porta', verticalPush: 'desenvolvimento com elástico', unilateral: 'afundo apoiado', calf: 'panturrilha em pé', core: 'Pallof press com elástico' };
  } else {
    menu = { squat: 'sentar e levantar da cadeira/agachamento livre', hinge: 'ponte de glúteo', push: 'flexão na variação do seu nível', pull: 'remada com mochila/garrafas', verticalPull: 'remada com toalha na porta', verticalPush: 'flexão inclinada/pike push-up leve', unilateral: 'subida em degrau baixo ou afundo apoiado', calf: 'panturrilha em pé', core: 'dead bug/prancha' };
  }
  if (eq.includes('barra fixa')) menu.verticalPull = 'barra fixa ou negativa controlada';
  if (p.knee) { menu.squat = 'sentar e levantar de cadeira alta ou leg press em amplitude confortável'; menu.unilateral = 'ponte de glúteo unilateral ou step baixo sem dor'; }
  if (p.back) { menu.hinge = 'ponte de glúteo/hip thrust leve'; menu.pull = 'remada apoiada no peito ou com elástico'; menu.core = 'dead bug/prancha curta'; }
  if (p.shoulder) { menu.push = 'supino/flexão com pegada neutra em amplitude sem dor'; menu.verticalPush = 'elevação lateral leve ou desenvolvimento parcial sem dor'; }
  if (p.wrist) menu.push = 'flexão com punho neutro (apoio fechado/alças) ou supino com pegada neutra';
  if (p.ankle) menu.calf = 'panturrilha sentado/sem impacto';
  return menu;
}
function splitName(p) {
  const a = assessProfile(p);
  if (a.days <= 1) return '1 dia: corpo todo + cardio nos outros dias';
  if (a.days === 2) return '2 dias: corpo todo A/B';
  if (a.days === 3) return a.level === 'iniciante' ? '3 dias: corpo todo A/B/A alternando' : (a.goal === 'forca' ? '3 dias: superior/inferior/corpo todo' : '3 dias: empurrar/puxar/pernas');
  if (a.days === 4) return '4 dias: superior/inferior repetido 2x';
  if (a.days === 5) return '5 dias: superior/inferior + empurrar/puxar/pernas';
  if (a.days === 6) return '6 dias: empurrar/puxar/pernas repetido 2x, só com recuperação muito boa';
  return '7 dias: 6 dias de treino + 1 de recuperação ativa; sete dias pesados seguidos não é uma boa divisão';
}
function restrictionAdvice(p) {
  const parts = [];
  if (p.knee) parts.push('Joelho: priorize amplitude confortável, cadeira alta/step baixo, fortaleça glúteo e quadríceps sem dor e evite salto e afundo profundo por enquanto.');
  if (p.back) parts.push('Lombar: evite carga pesada saindo do chão, torção sob carga e abdominal que provoque dor; prefira ponte, remada apoiada, dead bug e prancha curta.');
  if (p.shoulder) parts.push('Ombro: pegada neutra, amplitude sem pinçamento, nada de desenvolvimento atrás da cabeça; dor que pinça é critério para trocar o exercício.');
  if (p.wrist) parts.push('Punho: mantenha punho neutro com alças/apoio fechado e evite flexão com a palma forçando extensão.');
  if (p.hypertension) parts.push('Hipertensão: evite prender a respiração e ir à falha; respire durante o esforço, prefira RPE moderado e mantenha acompanhamento médico.');
  if (p.diabetes) parts.push('Diabetes: monitore glicemia conforme orientação médica, especialmente ao mudar volume/cardio, e tenha uma fonte rápida de carboidrato por perto se usa medicação que pode causar hipoglicemia.');
  if (p.asthma || p.breathless) parts.push('Respiração: aqueça mais longo, mantenha cardio em ritmo de conversa e pare diante de falta de ar desproporcional, chiado, dor/aperto no peito ou tontura.');
  return parts.join(' ');
}

// --------------------------------------------------------- respostas guiadas
function beginnerAnswer(p) {
  const parts = [];
  parts.push('Boa, você deu o passo mais difícil: decidir começar. E do jeito que você descreveu, o caminho certo não é academia pesada nem corrida — é começar com calma e ir subindo aos poucos. Quem sai do sedentarismo direto pro esforço intenso geralmente desiste ou se machuca; quem progride devagar, continua.');
  const b = bmiText(p);
  if (b) parts.push(b);
  if (p.breathless || p.lowEnergy) {
    parts.push('Um cuidado importante: falta de fôlego e desânimo constantes merecem uma conversa com um médico antes de esforço intenso, só pra checar coração, pressão e exames básicos. Isso não te impede de começar leve — caminhada tranquila costuma ser bem-vinda — mas é o que separa um começo seguro de um susto.');
  }
  parts.push([
    'Um começo simples e seguro, semana a semana:',
    '• Semanas 1–2: caminhada de 15 a 25 minutos, 4 a 5 dias, num ritmo em que você consegue conversar. Se faltar fôlego, diminui o ritmo, sem vergonha.',
    '• Semanas 3–4: sobe pra 30–40 minutos e inclui 1 minuto um pouco mais rápido a cada 5 minutos de caminhada normal.',
    '• A partir da semana 5: mantém a caminhada e soma 2 dias de força leve (levantar e sentar da cadeira, flexão na parede, remada com garrafa de água) — sempre parando antes da exaustão.',
  ].join('\n'));
  if (p.pushups || p.situps || p.daysPerWeek || p.minutesPerSession || (p.equipment && p.equipment.length)) {
    parts.push(assessmentText(p) + ' ' + prescriptionText(p));
    if (p.pushups || p.situps) {
      const push = capacitySets(p.pushups); const sit = capacitySets(p.situps);
      parts.push(`Como você já declarou capacidade, força leve pode entrar desde já 2x/semana abaixo do máximo: ${p.pushups ? `flexões ${push.sets}x${push.reps}` : 'flexão na parede/inclinada 2x8–12'} e ${p.situps ? `abdominais ${sit.sets}x${sit.reps}` : 'dead bug 2x6–8 por lado'}, com RPE 6–8 e 60–90s de descanso.`);
    }
  }
  parts.push('O resto que faz diferença nessa fase: dormir 7–9 horas, água ao longo do dia (sede é o guia; em geral 1,5–2 litros), e na comida, trocar aos poucos — mais proteína e comida de verdade, menos refrigerante e fritura. Sem dieta maluca: nessa fase, constância vence intensidade.');
  if (p.knee) parts.push('Com o joelho sensível, prefira caminhada em terreno plano e evite impacto (corrida e saltos) até seu personal avaliar.');
  if (p.back) parts.push('Com a lombar sensível, evite carga pesada e movimentos de torção no começo; mobilidade leve e caminhada costumam ajudar, e qualquer dor que irradia pra perna é sinal pra procurar médico.');
  parts.push('Quer que eu te explique como montar a primeira semana de caminhadas dia a dia, ou prefere dicas de alimentação pra acompanhar esse começo?');
  return parts.join('\n\n');
}

function loseWeightAnswer(p) {
  const parts = [];
  parts.push('Pra emagrecer de verdade, a conta é simples de falar e exige constância pra fazer: gastar um pouco mais do que consome, sem passar fome e sem perder músculo no caminho.');
  const b = bmiText(p);
  if (b) parts.push(b);
  if (p.sedentary || p.beginner) {
    parts.push('Como você está começando, o maior aliado agora não é treino pesado: é movimento diário. Caminhada progressiva (começando com 15–25 minutos e subindo semana a semana) queima, melhora o fôlego e o ânimo, e não destrói suas articulações. Força leve 2x por semana entra depois, pra segurar a massa muscular enquanto o peso cai.');
  } else {
    parts.push('Combine força (pra preservar músculo) com cardio moderado e aumente o movimento fora do treino: passos ao longo do dia contam mais do que parece.');
  }
  parts.push(assessmentText(p) + ' ' + prescriptionText(p));
  parts.push(proteinTarget(p));
  parts.push('Na comida, três ajustes que funcionam sem sofrimento: proteína em toda refeição (ovo, frango, peixe, feijão, iogurte), metade do prato de salada/legumes, e cortar o que é líquido com caloria (refrigerante, suco de caixinha, cerveja frequente). Uma perda saudável fica em torno de 0,5 a 1 kg por semana — mais rápido que isso costuma voltar.');
  if (p.breathless) parts.push('E o cuidado de sempre: com falta de fôlego, vale checar com um médico antes de apertar o ritmo.');
  parts.push('Se quiser, me conta como é sua alimentação hoje que eu te ajudo a ajustar sem montar dieta fechada — dieta montada quem faz é seu personal ou nutricionista.');
  return parts.join('\n\n');
}

function gainMassAnswer(p) {
  const parts = [];
  parts.push('Ganhar massa é treino de força com progressão + comida suficiente + sono. Sem um dos três, o resultado trava.');
  parts.push(assessmentText(p) + ' ' + prescriptionText(p));
  parts.push(proteinTarget(p) + ' Para crescer, coma um pouco acima do que gasta; se o peso não sobe em 2–3 semanas, falta comida, não treino.');
  parts.push(progressionText(p));
  parts.push(recoveryText(p));
  parts.push('A ficha em si quem monta é seu personal (é o trabalho dele e leva em conta seu corpo e sua rotina) — eu te ajudo com técnica, alimentação e dúvidas do caminho. Quer dica de refeição prática pra bater a proteína?');
  return parts.join('\n\n');
}

function painAnswer(p, nq) {
  const parts = ['Dor a gente trata com seriedade aqui, sem brincadeira.'];
  if (/\b(peito|coracao)\b/.test(nq)) {
    parts.push('Dor ou aperto no peito durante esforço é sinal de alerta: pare o treino e procure atendimento médico. Não tente "testar" se passa.');
  } else if (/\b(joelho)\b/.test(nq)) {
    parts.push('Dor no joelho pode vir de carga, técnica, fraqueza de quadríceps/glúteo ou algo estrutural — não dá pra diagnosticar por conversa. O seguro: reduza impacto e amplitude que dói, fortaleça com orientação e, se a dor persiste, incha ou trava, procure ortopedista ou fisioterapeuta. Avise seu personal antes do próximo treino pra ele adaptar.');
  } else if (/\b(lombar|coluna|costas)\b/.test(nq)) {
    parts.push('Dor lombar pede cautela: evite carga pesada, torção e levantamento do chão por enquanto. Caminhada e mobilidade leve costumam ser bem toleradas. Se a dor irradia pra perna, dá formigamento ou fraqueza, procure médico sem esperar. E avise seu personal pra adaptar o treino.');
  } else if (/\b(ombro)\b/.test(nq)) {
    parts.push('Ombro é articulação delicada: evite movimentos acima da cabeça e cargas que pinçam, e não force amplitude com dor. Persistindo, fisioterapeuta ou ortopedista avaliam melhor que qualquer dica. Avise seu personal pra adaptar.');
  } else {
    parts.push('Eu não substituo médico nem fisioterapeuta, e dor que persiste, incha, trava ou piora precisa de avaliação presencial. Enquanto isso, não treine "por cima" da dor: reduza carga e amplitude, e avise seu personal antes do próximo treino pra ele adaptar.');
  }
  parts.push('Dor muscular de treino (aquela que aparece 1–2 dias depois e melhora) é diferente de dor de lesão (pontual, aguda, numa articulação). Se é a segunda, trate como lesão.');
  return parts.join('\n\n');
}

function dietAnswer(p, nq) {
  if (/\b(antes|pre treino|pretreino)\b/.test(nq) && topicById('pre-treino')) return topicById('pre-treino').answer;
  if (/\b(depois|pos treino|postreino)\b/.test(nq) && topicById('pos-treino')) return topicById('pos-treino').answer;
  const parts = ['Alimentação boa pra quem treina não precisa ser complicada nem cara. A base: proteína em toda refeição, carboidrato pra dar energia (arroz, batata, aveia, frutas), gordura boa com moderação e bastante água.'];
  if (p.goal === 'emagrecer') parts.push('Pro seu objetivo de emagrecer, o ajuste é quantidade e escolhas: prato com metade de salada/legumes, proteína generosa, carboidrato medido e zero caloria líquida frequente. Sem passar fome — fome demais vira compulsão depois.');
  else if (p.goal === 'massa') parts.push('Pro seu objetivo de ganhar massa, o ajuste é comer um pouco mais do que gasta, com proteína alta e refeições regulares. Pular refeição é o erro mais comum de quem não cresce.');
  else parts.push('Se me disser seu objetivo (emagrecer, ganhar massa ou só saúde) e mais ou menos como você come hoje, eu afino a dica. Dieta fechada, com quantidades, quem monta é personal ou nutricionista.');
  if (p.weightKg || /\bproteina\b/.test(nq)) parts.push(proteinTarget(p));
  return parts.join('\n\n');
}

function supplementAnswer(p, nq) {
  if (/\bcreatina\b/.test(nq)) {
    return 'Creatina é o suplemento com mais evidência pra força e massa: 3 a 5g por dia, todo dia (inclusive sem treino), com água. Não precisa de fase de saturação nem de horário especial. Ela não faz milagre sozinha — funciona junto com treino progressivo e comida suficiente. Quem tem problema renal deve conversar com médico antes.';
  }
  if (/\bwhey\b/.test(nq)) {
    return 'Whey é só proteína prática em pó — útil quando você não consegue bater a proteína do dia com comida (ovo, frango, leite, feijão). Não é obrigatório nem superior à comida; é conveniência. Se sua alimentação já tem proteína suficiente, whey vira gasto desnecessário.';
  }
  if (/\b(pre treino|pretreino|cafeina|termogenico)\b/.test(nq)) {
    return 'Pré-treino e termogênico são, no fundo, cafeína com marketing. Café antes do treino faz efeito parecido por muito menos. Cuidado: cafeína à noite destrói o sono (e sono ruim destrói o resultado), e quem tem pressão alta ou ansiedade deve evitar estimulantes e falar com médico.';
  }
  if (/\b(bcaa|glutamina|colageno|multivitaminico|omega)\b/.test(nq)) {
    return 'Sendo honesto: BCAA e glutamina têm evidência fraca pra quem já come proteína suficiente. Colágeno pode ajudar articulação em alguns casos, ômega-3 e multivitamínico fazem mais sentido quando a alimentação é pobre. Antes de gastar com suplemento, garanta o básico: treino, proteína, sono. Suplemento é o último 5%, não a base.';
  }
  return 'Suplemento é complemento, não base. Os que têm evidência de verdade são poucos: creatina (força/massa) e whey (proteína prática, se faltar na comida). O resto é, em geral, marketing. Me diz qual suplemento você está pensando em tomar que eu te falo se vale o seu dinheiro.';
}

function motivationAnswer(p) {
  const parts = ['Ânimo não vem antes do treino — ele vem depois que você começa. Esperar vontade pra treinar é a armadilha: quem treina há anos também tem dia sem vontade, só que já aprendeu que 10 minutos de movimento mudam o humor do dia inteiro.'];
  if (p.sedentary || p.beginner || p.lowEnergy) {
    parts.push('No seu caso, não tente virar atleta de um dia pro outro. Meta pequena e cumprível: uma caminhada curta hoje, nem que sejam 10 minutos. Cada dia cumprido vira prova pra você mesmo de que consegue — é assim que o ânimo volta, pela ação, não pela espera.');
  } else {
    parts.push('Truques que funcionam: deixe a roupa separada, marque o treino como compromisso no dia, e nos dias ruins faça a versão curta em vez de faltar. Constância imperfeita vence perfeição intermitente.');
  }
  parts.push('E desânimo que não passa, junto com sono ruim e falta de energia por semanas, também merece atenção médica — às vezes é tireoide, vitamina, ou algo emocional que precisa de cuidado, não de força de vontade.');
  return parts.join('\n\n');
}

function plateauAnswer(p) {
  return [
    assessmentText(p),
    'Platô quase sempre é um destes cinco: volume baixo demais para o nível, volume alto demais para a recuperação, carga sem progressão registrada, comida/proteína insuficiente para o objetivo, ou sono curto.',
    prescriptionText(p),
    progressionText(p),
    proteinTarget(p),
    recoveryText(p),
    'Diagnóstico prático por 2 semanas: anote carga, reps, RPE, sono e peso corporal. Se reps sobem, mantenha; se caem com cansaço, alivie; se ficam iguais com recuperação boa, some volume ou troque a variação. A ficha nova em si quem monta é seu personal.',
  ].join('\n\n');
}

function homeAnswer(p) {
  const parts = ['Dá pra treinar muito bem em casa, sim — principalmente no começo. O corpo não sabe se a resistência vem de máquina ou do seu próprio peso; ele responde ao esforço e à progressão.'];
  const menu = exerciseMenu(p);
  parts.push(assessmentText(p) + ' ' + prescriptionText(p));
  parts.push(`Com o que você tem (${equipmentLabel(p)}), eu priorizaria: ${menu.squat}; ${menu.push}; ${menu.pull}; ${menu.hinge}; ${menu.unilateral}; ${menu.core}. Isso cobre pernas, empurrar, puxar, posterior/glúteo e core sem depender de máquina.`);
  if (assessProfile(p).minutes <= 30) parts.push('Com só ~30 minutos, use superséries antagonistas (ex.: flexão + remada) e 3–4 exercícios bem feitos, em vez de uma lista longa feita correndo.');
  if (p.sedentary || p.beginner) parts.push('Como você está começando, 2 a 3 dias por semana, sessões curtas e sem chegar à exaustão já geram progresso real. Aumente um pouco a cada semana: mais repetições, movimento mais lento ou variação mais difícil.');
  if (p.knee) parts.push('Com joelho sensível, prefira cadeira mais alta no senta-levanta e evite saltos.');
  parts.push('Quer que eu explique a técnica de algum desses movimentos? Na biblioteca do app tem vídeo de todos eles.');
  return parts.join('\n\n');
}

function elderlyAnswer(p) {
  const parts = ['Treinar na terceira idade é uma das melhores decisões pra saúde: força protege osso, equilíbrio previne queda e músculo é independência. A regra é progressão gentil e constância.'];
  parts.push('O que costuma funcionar: caminhada diária no seu ritmo, força leve 2x por semana (senta-levanta da cadeira, flexão na parede, remada com garrafa), equilíbrio com apoio (ficar num pé só segurando na parede) e mobilidade das articulações. Sem impacto e sem prender a respiração durante o esforço.');
  parts.push('Antes de apertar o ritmo, vale um check-up com seu médico — pressão, coração e articulações. E avise seu personal de qualquer remédio ou condição, pra ele adaptar com segurança.');
  return parts.join('\n\n');
}

function postpartumAnswer(p) {
  return [
    'Pós-parto é fase de reconstrução, não de cobrança — e aqui a seriedade é total: o retorno ao exercício precisa da liberação do seu obstetra, porque parto normal e cesárea têm tempos e cuidados diferentes, e o assoalho pélvico e a diástase precisam ser avaliados.',
    'Com liberação médica, o começo costuma ser caminhada leve, respiração e ativação suave do core e do assoalho pélvico, progredindo aos poucos. Corrida, salto e abdominal tradicional geralmente esperam mais. Se amamenta, hidratação e comida suficiente vêm antes de qualquer meta de peso.',
    'Converse com seu médico e avise seu personal — com acompanhamento, você volta com segurança e sem pressa. Quer dicas gerais de como retomar o movimento no dia a dia enquanto espera a liberação?',
  ].join('\n\n');
}

function anxietySleepAnswer(p, nq) {
  const parts = [];
  if (/\b(ansiedade|ansios[oa]|estresse|estressad[oa]|nervos[oa])\b/.test(nq)) {
    parts.push('Exercício é um dos remédios naturais mais fortes contra ansiedade: caminhada, treino de força moderado e rotina de sono regular reduzem os sintomas de forma consistente. Comece leve — esforço muito intenso, pra quem está ansioso e parado, pode dar sensação ruim no começo.');
    parts.push('Mas atenção: ansiedade que atrapalha a vida merece acompanhamento profissional (psicólogo/psiquiatra). Treino ajuda muito, mas não substitui tratamento quando ele é necessário.');
  }
  if (/\b(sono|dormir|insonia|durmo mal|acordo|descanso noturno)\b/.test(nq) || !parts.length) {
    const sono = topicById('sono');
    parts.push(sono ? sono.answer : 'Sono é onde o corpo se recupera: 7 a 9 horas, horário regular, quarto escuro e fresco, e nada de cafeína depois do meio da tarde. Treinar durante o dia melhora o sono da noite; treino muito intenso colado na hora de dormir pode atrapalhar algumas pessoas.');
  }
  return parts.join('\n\n');
}

function runningAnswer(p) {
  if (p.sedentary || p.beginner || p.breathless || (bmi(p) && bmi(p) >= 30)) {
    return [
      'Corrida agora, eu não recomendo — e não é por falta de capacidade sua, é por ordem das coisas. Correndo, cada passada joga 2 a 3 vezes o seu peso nas articulações; pra quem está saindo do sedentarismo' + (p.breathless ? ' e já sente falta de fôlego' : '') + ', isso costuma virar dor no joelho ou canelite e abandono em poucas semanas.',
      'O caminho que funciona: caminhada progressiva primeiro (15–25 minutos, subindo semana a semana). Quando você caminhar 40 minutos rápido sem sofrimento, aí sim entram trotes curtos intercalados — 1 minuto trotando, 2 caminhando. Em algumas semanas você estará correndo, com o corpo preparado pra isso.',
      'Quer que eu detalhe essa progressão semana a semana?',
    ].join('\n\n');
  }
  return 'Pra correr melhor: maioria dos treinos em ritmo confortável (conseguindo conversar), um treino um pouco mais forte por semana, progressão de no máximo ~10% de distância por semana e força de pernas 1–2x pra proteger as articulações. Dor pontual que piora durante a corrida é sinal pra parar e avaliar, não pra insistir.';
}


function wantsGeneralPlan(nq) {
  const completePlan = /\b(plano|programa|rotina)\b[^.]{0,50}\b(completo|completa|semanal|da semana|de treino|treino)\b/.test(nq)
    || /\b(treino|programa|rotina)\b[^.]{0,30}\b(completo|completa|semanal|da semana)\b/.test(nq);
  const addToPlan = /\b(acrescenta|acrescentar|inclui|incluir|coloca|colocar|adiciona|adicionar)\b[^.]{0,60}\b(plano|treino|rotina)\b/.test(nq);
  const buildPlan = /\b(monta|monte|montar|cria|crie|criar|faz|faca|fazer|passa|passe|passar|quero|preciso)\b[^.]{0,40}\b(plano|programa|rotina)\b/.test(nq);
  return completePlan || addToPlan || buildPlan;
}

function capacitySets(capacity) {
  if (!capacity) return { sets: 2, reps: 5 };
  if (capacity <= 5) return { sets: 3, reps: Math.max(1, Math.ceil(capacity / 2)) };
  if (capacity <= 20) return { sets: 2, reps: Math.ceil(capacity / 2) };
  return { sets: 3, reps: 12 };
}

function sessionLine(name, exercises, p) {
  const rx = prescription(p);
  const a = assessProfile(p);
  const chosen = a.minutes <= 30 ? exercises.slice(0, 4) : exercises;
  const timeNote = a.minutes <= 30 ? ' Em superséries antagonistas para caber no tempo.' : '';
  return `${name}: ${chosen.join('; ')}. Séries principais ${rx.sets}x${rx.reps}, descanso ${rx.rest}, RPE ${rx.rpe}.${timeNote}`;
}
function generalPlanAnswer(p) {
  const a = assessProfile(p);
  const rx = prescription(p);
  const menu = exerciseMenu(p);
  const push = capacitySets(p.pushups);
  const sit = capacitySets(p.situps);
  const parts = [];

  if (p.pushups || p.situps) {
    parts.push(`Perfeito — dá pra montar um plano completo usando o que você já consegue fazer: ${p.pushups ? `${p.pushups} flexões` : 'flexões no seu nível atual'} e ${p.situps ? `${p.situps} abdominais` : 'abdominais no seu nível atual'}. Não precisa tratar você como se estivesse no zero absoluto. A ideia é começar abaixo do seu máximo, repetir com técnica limpa e progredir um pouco por semana.`);
  }
  parts.push(assessmentText(p));
  parts.push(`Divisão escolhida pelos dias disponíveis: ${splitName(p)}. ${prescriptionText(p)}`);

  const pushExercise = p.pushups ? `flexões ${push.sets} séries de ${push.reps} repetições` : `${menu.push} ${rx.sets}x${rx.reps}`;
  const sitExercise = p.situps ? `abdominais ${sit.sets} séries de ${sit.reps} repetições` : `${menu.core} ${rx.sets}x${rx.reps}`;
  const fullA = sessionLine('Força A (corpo todo)', [
    'aquecimento leve de 5 minutos', `${menu.squat} ${rx.sets}x${rx.reps}`, pushExercise,
    `${menu.pull} ${rx.sets}x${rx.reps}`, sitExercise,
  ], p);
  const fullAFriday = p.pushups || p.situps
    ? `Força A de novo: repita o treino de segunda. Se segunda foi fácil e sem dor, faça flexões ${push.sets}x${push.reps + 1} e abdominais ${sit.sets}x${sit.reps + 1}; se foi pesado, repita as mesmas quantidades.`
    : sessionLine('Força A de novo', [`${menu.squat} ${rx.sets}x${rx.reps}`, pushExercise, `${menu.pull} ${rx.sets}x${rx.reps}`, sitExercise], p);
  const fullB = sessionLine('Força B (corpo todo)', [
    `${menu.hinge} ${rx.sets}x${rx.reps}`, `${menu.verticalPush} ${rx.sets}x${rx.reps}`,
    `${menu.unilateral} 2–3x6–10 por lado`, `${menu.calf} 2–3x12–15`, `${menu.core} 3x20–40s ou 8–12 reps`,
  ], p);
  const upperA = sessionLine('Superior A', [`${menu.push} ${rx.sets}x${rx.reps}`, `${menu.pull} ${rx.sets}x${rx.reps}`, `${menu.verticalPush} 2–3x8–12`, `${menu.verticalPull} 2–3x8–12`, sitExercise], p);
  const upperB = sessionLine('Superior B', [`${menu.verticalPull} ${rx.sets}x${rx.reps}`, `${menu.verticalPush} ${rx.sets}x${rx.reps}`, `${menu.pull} 2–3x10–15`, `${menu.push} 2–3x10–15`, `${menu.core} 3x8–12`], p);
  const lowerA = sessionLine('Inferior A', [`${menu.squat} ${rx.sets}x${rx.reps}`, `${menu.hinge} ${rx.sets}x${rx.reps}`, `${menu.unilateral} 2–3x6–10 por lado`, `${menu.calf} 3x10–15`, sitExercise], p);
  const lowerB = sessionLine('Inferior B', [`${menu.hinge} ${rx.sets}x${rx.reps}`, `${menu.squat} 2–3x8–12`, `${menu.unilateral} 2–3x8–12 por lado`, `${menu.calf} 3x12–20`, `${menu.core} 3x20–40s`], p);
  const pushDay = sessionLine('Empurrar', [pushExercise, `${menu.verticalPush} ${rx.sets}x${rx.reps}`, 'flexão inclinada ou elevação lateral 2–3x10–15', 'tríceps com elástico/banco 2–3x10–15'], p);
  const pullDay = sessionLine('Puxar', [`${menu.verticalPull} ${rx.sets}x${rx.reps}`, `${menu.pull} ${rx.sets}x${rx.reps}`, 'remada aberta/face pull com elástico 2–3x12–15', 'rosca com halteres/elástico 2–3x10–15', sitExercise], p);
  const legsDay = sessionLine('Pernas', [`${menu.squat} ${rx.sets}x${rx.reps}`, `${menu.hinge} ${rx.sets}x${rx.reps}`, `${menu.unilateral} 2–3x6–10 por lado`, `${menu.calf} 3x10–15`, `${menu.core} 3x8–12`], p);
  const cardio = a.goal === 'emagrecer'
    ? 'Cardio leve + passos: 25–40 minutos em ritmo de conversa; some passos ao longo do dia.'
    : 'Cardio leve e mobilidade: 20–30 minutos em ritmo confortável + 5 minutos de mobilidade.';
  const recoveryDay = 'Descanso/recuperação ativa: passos leves, mobilidade e sono; sem treino pesado.';

  let week;
  if (a.days <= 1) week = [fullA, cardio, recoveryDay, cardio, recoveryDay, cardio, recoveryDay];
  else if (a.days === 2) week = [fullA, cardio, recoveryDay, fullB, recoveryDay, cardio, recoveryDay];
  else if (a.days === 3 && a.level === 'iniciante') week = [fullA, cardio, fullB, 'Descanso ou caminhada leve opcional de 15–25 minutos, sem forçar.', fullAFriday, a.goal === 'emagrecer' ? cardio : 'Cardio moderado-leve: 25–40 minutos no ritmo de conversa, somente se estiver se sentindo bem.', 'Descanso total.'];
  else if (a.days === 3 && a.goal === 'forca') week = [upperA, recoveryDay, lowerA, recoveryDay, fullA, cardio, recoveryDay];
  else if (a.days === 3) week = [pushDay, recoveryDay, pullDay, recoveryDay, legsDay, cardio, recoveryDay];
  else if (a.days === 4) week = [upperA, lowerA, recoveryDay, upperB, lowerB, cardio, recoveryDay];
  else if (a.days === 5) week = [upperA, lowerA, recoveryDay, pushDay, pullDay, legsDay, recoveryDay];
  else week = [pushDay, pullDay, legsDay, pushDay, pullDay, legsDay, recoveryDay];
  const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
  parts.push(['Plano geral da semana:', ...week.map((line, i) => `• ${weekdays[i]} — ${line}`)].join('\n'));

  if (p.pushups || p.situps) {
    parts.push([
      'Progressão nas próximas 4 semanas:',
      `• Semana 1: flexões ${push.sets}x${push.reps} e abdominais ${sit.sets}x${sit.reps}, terminando cada série com 2–3 repetições de reserva.`,
      '• Semana 2: acrescente 1 série ou 1–2 repetições por série, sem perder a técnica.',
      `• Semana 3: mire flexões ${push.sets + 1}x${push.reps + 2} e abdominais ${sit.sets + 1}x${sit.reps + 2}, se as semanas anteriores foram tranquilas.`,
      '• Semana 4: consolide; se estiver fácil, diminua o descanso ou use uma variação um pouco mais difícil. Se estiver pesado, repita a semana 3 — progredir também é não regredir.',
    ].join('\n'));
  }
  parts.push('Progressão de carga e volume: ' + progressionText(p));
  parts.push(proteinTarget(p));
  parts.push(recoveryText(p));
  const restrictions = restrictionAdvice(p);
  if (restrictions) parts.push(restrictions);
  if (p.breathless || p.lowEnergy) {
    parts.push('Como você relatou falta de fôlego/desânimo, mantenha o cardio leve e vale uma avaliação médica antes de aumentar a intensidade. Pare o treino e procure atendimento se houver dor ou aperto no peito, falta de ar desproporcional, tontura, palpitação ou dor aguda.');
  } else {
    parts.push('Segurança: pare e procure avaliação se houver dor aguda, dor ou aperto no peito, falta de ar desproporcional, tontura ou palpitação. Dor muscular leve nos dias seguintes é comum; dor numa articulação, não.');
  }
  parts.push('Isto é um plano geral de orientação, não a ficha oficial do seu personal. A ficha leva em conta avaliação, restrições e equipamentos e é o personal quem monta e ajusta para você; se algo aqui conflitar com a orientação dele, siga o personal.');
  return parts.join('\n\n');
}

function expertAnswer(p, nq) {
  const asksProtein = /\b(proteina|quantas gramas|gramas de proteina)\b/.test(nq);
  const asksProgression = /\b(progredir|progressao|aumentar (a )?carga|subir (a )?carga|quando aumento|volume de treino|quantas series por semana)\b/.test(nq);
  const asksPrescription = /\b(quantas series|quantas repeticoes|faixa de repeticoes|tempo de descanso|descanso entre|qual rpe|rpe|series e repeticoes)\b/.test(nq);
  const asksSplit = /\b(divisao|dividir o treino|quantas vezes por semana|quantos dias|frequencia de treino|treinar quantos dias)\b/.test(nq);
  const asksRecovery = /\b(recuperacao|descanso muscular|dor muscular|quanto descansar|deload|sono e treino|dormindo pouco|durmo pouco)\b/.test(nq);
  if (!asksProtein && !asksProgression && !asksPrescription && !asksSplit && !asksRecovery) return null;
  const parts = [assessmentText(p)];
  if (asksPrescription || asksSplit) parts.push(prescriptionText(p));
  if (asksSplit) parts.push(`Divisão que faz sentido para você: ${splitName(p)}. A lógica é repetir cada grupo 1–2x/semana com volume recuperável, em vez de destruir um músculo num dia e ficar 6 dias sem estímulo.`);
  if (asksProgression) parts.push(progressionText(p));
  if (asksProtein) parts.push(proteinTarget(p));
  if (asksRecovery) parts.push(recoveryText(p));
  const restrictions = restrictionAdvice(p);
  if (restrictions) parts.push(restrictions);
  return parts.join('\n\n');
}

// --------------------------------------------------------------- principal
async function answer(question, queryFn, history) {
  const q = String(question || '').trim();
  if (!q) return { answer: 'Escreva sua pergunta que eu tento ajudar. 🙂', source: 'fallback', suggestChat: false };
  if (q.length > 1000) return { answer: 'Sua pergunta ficou muito longa. Tente resumir que eu respondo melhor.', source: 'fallback', suggestChat: false };
  const nq = norm(q);

  // Perfil acumulado da conversa (histórico + pergunta atual).
  const profile = {};
  const hist = Array.isArray(history) ? history.slice(-12) : [];
  for (const h of hist) {
    if (h && h.from === 'user' && h.text) extractProfile(h.text, profile);
  }
  extractProfile(q, profile);
  const hasContext = Object.keys(profile).length > 0;

  const reply = (text, source, extra) => Object.assign({ answer: text, source, suggestChat: false }, extra || {});

  // 1. Perigoso/ilegal: tirada de recusa, zero instrução.
  if (DANGEROUS_PATTERNS.some((re) => re.test(nq))) return reply(pickRoast('dangerous'), 'dangerous');

  // 2. Plano completo/semanal: responder ao pedido com plano geral,
  //    usando a capacidade declarada. Isto vem antes do fluxo de iniciante
  //    para não repetir o roteiro genérico quando a pessoa já deu dados.
  //    Pedido explícito de "ficha" continua sendo do personal.
  if (wantsGeneralPlan(nq) && !/\bficha\b/.test(nq) && !profile.postpartum && !profile.pregnant && !/\b(dor|aperto)\b[^.]{0,20}\bpeito\b|\bdor aguda\b/.test(nq)) {
    return reply(generalPlanAnswer(profile), 'general-plan');
  }

  // 3. Pedido de ficha/treino montado: ficha é receita, IA só orienta.
  if (/\b(monta|monte|montar|cria|crie|criar|faz|faca|fazer|passa|passe|passar|me da|quero)\b[^.]{0,30}\b(ficha|treino|treinos|dieta|cardapio)\b/.test(nq)
      || /\bficha de treino\b/.test(nq)) {
    return reply('Ficha de treino montada eu não faço — e é de propósito: a ficha é o trabalho do seu personal, que conhece seu corpo, suas restrições e sua rotina (é o pacote mensal ou a ficha avulsa aqui do app). O que eu faço bem é te orientar: técnica dos exercícios, alimentação, como progredir, como começar. Me diz seu objetivo e seu nível que eu te dou o caminho.', 'no-ficha');
  }

  // 4. Pós-parto / gravidez: cautela total.
  if (profile.postpartum) return reply(postpartumAnswer(profile), 'postpartum');
  if (profile.pregnant) {
    return reply('Na gravidez, exercício costuma fazer muito bem — mas só com liberação e acompanhamento do obstetra, porque cada gestação é uma. Em geral, caminhada e força leve adaptada são bem-vindas; impacto, carga pesada e exercícios deitada de barriga pra cima por muito tempo pedem orientação específica. Converse com seu médico e avise seu personal pra adaptar tudo com segurança.', 'pregnant');
  }

  // 5. Perguntas de prescrição/progressão/proteína/recuperação/divisão:
  //    responder com o raciocínio aplicado ao perfil, não com tópico genérico.
  const expert = expertAnswer(profile, nq);
  if (expert && !/\b(dor|aperto)\b[^.]{0,20}\bpeito\b/.test(nq)) return reply(expert, 'expert');

  // 6. Dor/lesão/remédio/condição: sério, encaminha. (Falta de fôlego e
  //    desânimo de quem está começando caem no fluxo de iniciante, que já
  //    recomenda médico — não são despachados com resposta genérica.)
  const painOrHealth = /\b(dor|doendo|dolorid[oa]|lesao|lesionei|machuc|torci|quebrei|inchad[oa]|inflamad[oa]|remedio|medicamento|antibiotico|diabetes|hipertensao|pressao alta|colesterol|asma|hernia|artrose|tendinite|bursite|anabolizante|testosterona|hormonio|ciclo de bomba|tomar bomba|usar bomba)\b/.test(nq);
  const starting = profile.sedentary || profile.beginner
    || /\b(comecar|comeco|iniciar|inicio|voltar a treinar|primeiros passos|por onde comeco|dica pra iniciar|dica para iniciar|quero comecar)\b/.test(nq);
  if (painOrHealth && !starting) return reply(painAnswer(profile, nq), 'health');

  // 7. Começar do zero / sedentário: acolhe, contextualiza, progride.
  if (starting) return reply(beginnerAnswer(profile), 'beginner');

  // 8. Terceira idade.
  if (profile.elderly && /\b(treinar|exercicio|comecar|academia|caminhada|forca|posso)\b/.test(nq)) {
    return reply(elderlyAnswer(profile), 'elderly');
  }

  // 9. Corrida (com contexto: sedentário não corre ainda).
  if (/\b(corrida|correr|corro|trotes?)\b/.test(nq)) return reply(runningAnswer(profile), 'running');

  // 10. Treino em casa / sem equipamento.
  if (profile.home || /\b(em casa|sem equipamento|sem academia)\b/.test(nq)) {
    return reply(homeAnswer(profile), 'home');
  }

  // 11. Objetivos.
  if (/\b(emagrecer|perder peso|perder barriga|secar|queimar gordura|definir|diminuir o peso)\b/.test(nq)) {
    return reply(loseWeightAnswer(profile), 'lose-weight');
  }
  if (/\b(ganhar massa|ganhar musculo|hipertrofia|ficar grande|massa muscular|ganhar peso)\b/.test(nq)) {
    return reply(gainMassAnswer(profile), 'gain-mass');
  }

  // 12. Platô, motivação, ansiedade/sono.
  if (/\b(plato|travado|travou|nao evoluo|nao progrido|estagnado|sem resultado|nao vejo resultado)\b/.test(nq)) {
    return reply(plateauAnswer(profile), 'plateau');
  }
  if (/\b(ansiedade|ansios[oa]|estresse|estressad[oa]|insonia|durmo mal|dormir mal|sono ruim)\b/.test(nq)) {
    return reply(anxietySleepAnswer(profile, nq), 'anxiety-sleep');
  }
  if (/\b(motivacao|sem animo|desanimad[oa]|sem vontade|preguica|desistir|quero desistir|cansado de treinar)\b/.test(nq)) {
    return reply(motivationAnswer(profile), 'motivation');
  }

  // 13. Suplemento e dieta.
  if (/\b(suplemento|whey|creatina|bcaa|glutamina|colageno|pre treino|pretreino|termogenico|multivitaminico|omega 3)\b/.test(nq)) {
    return reply(supplementAnswer(profile, nq), 'supplement');
  }
  if (/\b(dieta|alimentacao|comer|comida|refeicao|proteina|caloria|macros|cardapio)\b/.test(nq)) {
    return reply(dietAnswer(profile, nq), 'diet');
  }

  // 14. Follow-up curto usando o contexto ("e depois?", "quantas vezes?").
  if (hasContext && nq.split(' ').length <= 6) {
    if (/\b(depois|e ai|proximo passo|continuar|e agora)\b/.test(nq) && (profile.sedentary || profile.beginner)) {
      return reply('Depois das primeiras semanas de caminhada, o próximo passo é somar força leve 2x por semana e aumentar o tempo de caminhada aos poucos — sempre um degrau por vez. Quando caminhar 40 minutos rápido ficar fácil, a gente conversa sobre trotes curtos. E a ficha estruturada, quando você quiser, seu personal monta pra você.', 'followup');
    }
    if (/\b(quantas vezes|quantos dias|frequencia)\b/.test(nq)) {
      return reply(assessmentText(profile) + ' ' + splitName(profile) + '. ' + prescriptionText(profile), 'expert');
    }
  }

  // 15. Saudação.
  if (GREETINGS.has(nq) || ((nq.startsWith('oi ') || nq.startsWith('ola ')) && nq.split(' ').length <= 3)) {
    return reply(kb.greeting, 'greeting');
  }

  // 16. Tópico forte da base curada.
  const strong = bestTopic(nq);
  if (strong.topic && strong.score >= 4) {
    return reply(strong.topic.answer, 'topic', { topicId: strong.topic.id });
  }

  // 17. Exercício do catálogo — só correspondência forte.
  const exercises = await queryFn(
    'SELECT id, name, group_name, type, video_title, channel, youtube_url FROM exercises ORDER BY id'
  );
  let bestEx = null; let best = { score: 0, tokens: 0 };
  for (const ex of exercises) {
    const s = exerciseScore(nq, ex);
    if (s.score > best.score) { best = s; bestEx = ex; }
  }
  const explicitExercise = /\b(como (faz|fazer|executa|executar)|execucao|tecnica|exercicio|video)\b/.test(nq);
  if (bestEx && (best.score >= 4 || (best.score >= 2 && explicitExercise) || (best.score >= 1 && best.firstMatch && explicitExercise))) {
    const tip = (kb.groupTips || {})[bestEx.group_name] || {};
    const variants = exercises
      .filter((e) => e.id !== bestEx.id && exerciseScore(nq, e).score >= 2)
      .slice(0, 4).map((e) => e.name);
    const parts = [`${bestEx.name} (${bestEx.group_name}):`];
    if (tip.execution) parts.push(tip.execution);
    if (tip.mistakes) parts.push(tip.mistakes);
    if (bestEx.video_title) parts.push(`Vídeo na biblioteca: "${bestEx.video_title}"${bestEx.channel ? ` (${bestEx.channel})` : ''} — assista em Exercícios para ver a execução.`);
    return reply(parts.join('\n\n'), 'exercise', { exercise: exercisePublic(bestEx), variants });
  }

  // 18. Grupo muscular pedido explicitamente.
  const syn = kb.groupSynonyms || {};
  let group = null;
  for (const key of Object.keys(syn)) {
    if (nq.includes(key)) { group = syn[key]; break; }
  }
  if (group && /\b(exercicio|exercicios|treino|treinar|fortalecer|trabalhar|dica|quais|lista)\b/.test(nq)) {
    const ofGroup = exercises.filter((e) => e.group_name === group).slice(0, 4);
    const tip = (kb.groupTips || {})[group] || {};
    const parts = [`Na biblioteca tem estes exercícios de ${group}: ${ofGroup.map((e) => e.name).join(', ')}.`];
    if (tip.execution) parts.push(tip.execution);
    if (tip.mistakes) parts.push(tip.mistakes);
    return reply(parts.join('\n\n'), 'group', { group, variants: ofGroup.map((e) => e.name) });
  }

  // 19. Tópico fraco, fora do tema, desconhecido fitness.
  if (strong.topic && strong.score >= 2) return reply(strong.topic.answer, 'topic', { topicId: strong.topic.id });
  if (OFFTOPIC_PATTERNS.some((re) => re.test(nq))) return reply(pickRoast('offTopic'), 'offtopic');
  if (looksFitness(nq)) return reply(pickRoast('unknownFitness'), 'unknown', { suggestChat: true });
  return reply(pickRoast('offTopic'), 'offtopic');
}

module.exports = { answer, greeting: kb.greeting, _extractProfile: extractProfile, _bmi: bmi, _assessProfile: assessProfile, _prescription: prescription, _proteinTarget: proteinTarget, _splitName: splitName };
