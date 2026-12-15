// assistant.js — Assistente TT: conversa com contexto, zero custo, sem API externa.
//
// O motor entende a pergunta antes de responder:
//   1. Extrai dados pessoais da conversa (altura, peso, idade, sedentarismo,
//      sintomas, objetivo, restrições, local de treino) e lembra deles nas
//      mensagens seguintes da mesma sessão (histórico enviado pelo app).
//   2. Identifica a intenção real (começar do zero, emagrecer, ganhar massa,
//      dor, dieta, suplemento, motivação, platô, treino em casa, terceira
//      idade, pós-parto, ansiedade/sono...) e responde À PERGUNTA FEITA.
//   3. Só sugere exercício do catálogo quando a pessoa pede exercício ou
//      menciona um nome de verdade — nunca por uma palavra solta ("peso"
//      não é pedido de "giro russo com peso").
//   4. Nunca monta ficha de treino: ficha é receita (pacote mensal/avulsa
//      via personal). Aqui é dica e orientação geral.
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
  parts.push('Na comida, três ajustes que funcionam sem sofrimento: proteína em toda refeição (ovo, frango, peixe, feijão, iogurte), metade do prato de salada/legumes, e cortar o que é líquido com caloria (refrigerante, suco de caixinha, cerveja frequente). Uma perda saudável fica em torno de 0,5 a 1 kg por semana — mais rápido que isso costuma voltar.');
  if (p.breathless) parts.push('E o cuidado de sempre: com falta de fôlego, vale checar com um médico antes de apertar o ritmo.');
  parts.push('Se quiser, me conta como é sua alimentação hoje que eu te ajudo a ajustar sem montar dieta fechada — dieta montada quem faz é seu personal ou nutricionista.');
  return parts.join('\n\n');
}

function gainMassAnswer(p) {
  const parts = [];
  parts.push('Ganhar massa é treino de força com progressão + comida suficiente + sono. Sem um dos três, o resultado trava.');
  if (p.weightKg) {
    parts.push(`Com ${fmt(p.weightKg)}kg, uma referência geral de proteína pra quem treina pra hipertrofia fica entre ${Math.round(p.weightKg * 1.6)}g e ${Math.round(p.weightKg * 2.2)}g por dia, espalhados nas refeições. E pra crescer, precisa comer um pouco acima do que gasta — se o peso não sobe em 2–3 semanas, falta comida, não treino.`);
  } else {
    parts.push('Uma referência geral: 1,6 a 2,2g de proteína por quilo de peso corporal por dia, e comer um pouco acima do que gasta. Se o peso não sobe em 2–3 semanas, falta comida, não treino.');
  }
  parts.push('No treino, o que constrói é progressão: anotar carga e repetições e tentar superar um pouquinho a cada semana, com técnica limpa e descanso de 48h pro mesmo músculo. Dormir 7–9 horas é onde o músculo realmente se reconstrói.');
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
    'Platô quase sempre é um destes quatro: mesmo treino há muito tempo (o corpo adaptou), comida insuficiente pro objetivo, sono curto, ou descanso demais/de menos entre treinos do mesmo músculo.',
    'O ajuste clássico: mude uma variável por vez — progressão de carga anotada, variação de exercício, mais uma série, ou técnica mais lenta. E confira o básico antes de complicar: proteína do dia, 7–9h de sono e constância nas últimas 4 semanas. Na maioria dos casos, o platô é falta de progressão registrada, não falta de treino novo.',
    'Me conta há quanto tempo está travado e o que você treina hoje que eu te ajudo a achar o gargalo. A ficha nova em si quem monta é seu personal.',
  ].join('\n\n');
}

function homeAnswer(p) {
  const parts = ['Dá pra treinar muito bem em casa, sim — principalmente no começo. O corpo não sabe se a resistência vem de máquina ou do seu próprio peso; ele responde ao esforço e à progressão.'];
  parts.push('Movimentos que cobrem o corpo todo sem equipamento: sentar e levantar da cadeira (pernas), flexão na parede ou no chão conforme o nível (peito/braços), remada com garrafa de água ou mochila (costas), ponte de glúteo (posterior/glúteo) e prancha curta (abdômen). Caminhada na rua ou no lugar completa o cardio.');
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

  // 2. Pedido de ficha/treino montado: ficha é receita, IA só orienta.
  if (/\b(monta|montar|cria|criar|faz|fazer|passa|passar|me da|quero)\b[^.]{0,30}\b(ficha|treino|treinos|dieta|cardapio)\b/.test(nq)
      || /\bficha de treino\b/.test(nq)) {
    return reply('Ficha de treino montada eu não faço — e é de propósito: a ficha é o trabalho do seu personal, que conhece seu corpo, suas restrições e sua rotina (é o pacote mensal ou a ficha avulsa aqui do app). O que eu faço bem é te orientar: técnica dos exercícios, alimentação, como progredir, como começar. Me diz seu objetivo e seu nível que eu te dou o caminho.', 'no-ficha');
  }

  // 3. Pós-parto / gravidez: cautela total.
  if (profile.postpartum) return reply(postpartumAnswer(profile), 'postpartum');
  if (profile.pregnant) {
    return reply('Na gravidez, exercício costuma fazer muito bem — mas só com liberação e acompanhamento do obstetra, porque cada gestação é uma. Em geral, caminhada e força leve adaptada são bem-vindas; impacto, carga pesada e exercícios deitada de barriga pra cima por muito tempo pedem orientação específica. Converse com seu médico e avise seu personal pra adaptar tudo com segurança.', 'pregnant');
  }

  // 4. Dor/lesão/remédio/condição: sério, encaminha. (Falta de fôlego e
  //    desânimo de quem está começando caem no fluxo de iniciante, que já
  //    recomenda médico — não são despachados com resposta genérica.)
  const painOrHealth = /\b(dor|doendo|dolorid[oa]|lesao|lesionei|machuc|torci|quebrei|inchad[oa]|inflamad[oa]|remedio|medicamento|antibiotico|diabetes|hipertensao|pressao alta|colesterol|asma|hernia|artrose|tendinite|bursite|anabolizante|testosterona|hormonio|ciclo de bomba|tomar bomba|usar bomba)\b/.test(nq);
  const starting = profile.sedentary || profile.beginner
    || /\b(comecar|comeco|iniciar|inicio|voltar a treinar|primeiros passos|por onde comeco|dica pra iniciar|dica para iniciar|quero comecar)\b/.test(nq);
  if (painOrHealth && !starting) return reply(painAnswer(profile, nq), 'health');

  // 5. Começar do zero / sedentário: acolhe, contextualiza, progride.
  if (starting) return reply(beginnerAnswer(profile), 'beginner');

  // 6. Terceira idade.
  if (profile.elderly && /\b(treinar|exercicio|comecar|academia|caminhada|forca|posso)\b/.test(nq)) {
    return reply(elderlyAnswer(profile), 'elderly');
  }

  // 7. Corrida (com contexto: sedentário não corre ainda).
  if (/\b(corrida|correr|corro|trotes?)\b/.test(nq)) return reply(runningAnswer(profile), 'running');

  // 8. Treino em casa / sem equipamento.
  if (profile.home || /\b(em casa|sem equipamento|sem academia)\b/.test(nq)) {
    return reply(homeAnswer(profile), 'home');
  }

  // 9. Objetivos.
  if (/\b(emagrecer|perder peso|perder barriga|secar|queimar gordura|definir|diminuir o peso)\b/.test(nq)) {
    return reply(loseWeightAnswer(profile), 'lose-weight');
  }
  if (/\b(ganhar massa|ganhar musculo|hipertrofia|ficar grande|massa muscular|ganhar peso)\b/.test(nq)) {
    return reply(gainMassAnswer(profile), 'gain-mass');
  }

  // 10. Platô, motivação, ansiedade/sono.
  if (/\b(plato|travado|travou|nao evoluo|nao progrido|estagnado|sem resultado|nao vejo resultado)\b/.test(nq)) {
    return reply(plateauAnswer(profile), 'plateau');
  }
  if (/\b(ansiedade|ansios[oa]|estresse|estressad[oa]|insonia|durmo mal|dormir mal|sono ruim)\b/.test(nq)) {
    return reply(anxietySleepAnswer(profile, nq), 'anxiety-sleep');
  }
  if (/\b(motivacao|sem animo|desanimad[oa]|sem vontade|preguica|desistir|quero desistir|cansado de treinar)\b/.test(nq)) {
    return reply(motivationAnswer(profile), 'motivation');
  }

  // 11. Suplemento e dieta.
  if (/\b(suplemento|whey|creatina|bcaa|glutamina|colageno|pre treino|pretreino|termogenico|multivitaminico|omega 3)\b/.test(nq)) {
    return reply(supplementAnswer(profile, nq), 'supplement');
  }
  if (/\b(dieta|alimentacao|comer|comida|refeicao|proteina|caloria|macros|cardapio)\b/.test(nq)) {
    return reply(dietAnswer(profile, nq), 'diet');
  }

  // 12. Follow-up curto usando o contexto ("e depois?", "quantas vezes?").
  if (hasContext && nq.split(' ').length <= 6) {
    if (/\b(depois|e ai|proximo passo|continuar|e agora)\b/.test(nq) && (profile.sedentary || profile.beginner)) {
      return reply('Depois das primeiras semanas de caminhada, o próximo passo é somar força leve 2x por semana e aumentar o tempo de caminhada aos poucos — sempre um degrau por vez. Quando caminhar 40 minutos rápido ficar fácil, a gente conversa sobre trotes curtos. E a ficha estruturada, quando você quiser, seu personal monta pra você.', 'followup');
    }
    if (/\b(quantas vezes|quantos dias|frequencia)\b/.test(nq)) {
      const t = topicById('frequencia');
      if (t) return reply(t.answer, 'topic', { topicId: 'frequencia' });
    }
  }

  // 13. Saudação.
  if (GREETINGS.has(nq) || ((nq.startsWith('oi ') || nq.startsWith('ola ')) && nq.split(' ').length <= 3)) {
    return reply(kb.greeting, 'greeting');
  }

  // 14. Tópico forte da base curada.
  const strong = bestTopic(nq);
  if (strong.topic && strong.score >= 4) {
    return reply(strong.topic.answer, 'topic', { topicId: strong.topic.id });
  }

  // 15. Exercício do catálogo — só correspondência forte.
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

  // 16. Grupo muscular pedido explicitamente.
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

  // 17. Tópico fraco, fora do tema, desconhecido fitness.
  if (strong.topic && strong.score >= 2) return reply(strong.topic.answer, 'topic', { topicId: strong.topic.id });
  if (OFFTOPIC_PATTERNS.some((re) => re.test(nq))) return reply(pickRoast('offTopic'), 'offtopic');
  if (looksFitness(nq)) return reply(pickRoast('unknownFitness'), 'unknown', { suggestChat: true });
  return reply(pickRoast('offTopic'), 'offtopic');
}

module.exports = { answer, greeting: kb.greeting, _extractProfile: extractProfile, _bmi: bmi };
