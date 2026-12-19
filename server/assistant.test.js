'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const assistant = require('./assistant');

const noExercises = async () => [];

test('plano completo usa flexões/abdominais declarados sem repetir roteiro de sedentário', async () => {
  const result = await assistant.answer(
    'Eu acho que eu ja consigo fazer 10 flexoes e 10 abdominais. Entao pode acrescentar ao meu plano de treino. Mas monte um plano de treino completo',
    noExercises,
    [{ from: 'user', text: 'Estou sedentário, 1,70m, 95kg, sem fôlego e sem ânimo. Como começo?' }],
  );

  assert.equal(result.source, 'general-plan');
  assert.match(result.answer, /10 flexões e 10 abdominais/);
  assert.match(result.answer, /flexões 2 séries de 5 repetições/);
  assert.match(result.answer, /abdominais 2 séries de 5 repetições/);
  for (const day of ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']) {
    assert.match(result.answer, new RegExp(day));
  }
  assert.match(result.answer, /Progressão nas próximas 4 semanas/);
  assert.match(result.answer, /Semana 3: mire flexões 3x7 e abdominais 3x7/);
  assert.match(result.answer, /dor ou aperto no peito, falta de ar desproporcional/);
  assert.match(result.answer, /não a ficha oficial do seu personal/);
  assert.doesNotMatch(result.answer, /Boa, você deu o passo mais difícil/);
  assert.doesNotMatch(result.answer, /Semanas 1–2: caminhada de 15 a 25 minutos/);
  assert.doesNotMatch(result.answer, /A partir da semana 5/);
});

test('capacidade declarada é extraída com e sem acento', () => {
  const profile = assistant._extractProfile('Consigo fazer 12 flexões e abdominais: 15', {});
  assert.equal(profile.pushups, 12);
  assert.equal(profile.situps, 15);
});

test('pedido explícito de ficha continua sendo encaminhado ao personal', async () => {
  const result = await assistant.answer('Monte minha ficha de treino completa', noExercises, []);
  assert.equal(result.source, 'no-ficha');
  assert.match(result.answer, /Ficha de treino montada eu não faço/);
});

test('começo sedentário sem pedido de plano mantém acolhimento progressivo', async () => {
  const result = await assistant.answer(
    'Estou sedentário, 1,70m, 95kg, sem fôlego. Como começo?',
    noExercises,
    [],
  );
  assert.equal(result.source, 'beginner');
  assert.match(result.answer, /caminhada de 15 a 25 minutos/);
});

test('extrai nível, objetivo, equipamento, dias, tempo, restrição, sono e carga', () => {
  const profile = assistant._extractProfile(
    'Sou intermediário, treino há 2 anos, objetivo ganhar massa, academia completa, consigo treinar 4 dias por semana, 60 minutos por treino, tenho dor no ombro, durmo 6 horas e faço supino com 60 kg por 8 repetições.',
    {},
  );
  assert.equal(profile.level, 'intermediario');
  assert.equal(profile.trainingMonths, 24);
  assert.equal(profile.goal, 'massa');
  assert.deepEqual(profile.equipment, ['academia']);
  assert.equal(profile.daysPerWeek, 4);
  assert.equal(profile.minutesPerSession, 60);
  assert.equal(profile.shoulder, true);
  assert.equal(profile.sleepHours, 6);
  assert.deepEqual(profile.loads.supino, { kg: 60, reps: 8 });
});

test('plano 4 dias academia/massa usa divisão superior-inferior, RPE, proteína e progressão', async () => {
  const result = await assistant.answer(
    'Monte um plano de treino completo. Sou intermediário, quero ganhar massa, tenho academia completa, consigo 4 dias por semana, 60 minutos por treino, peso 80 kg e faço supino com 60 kg por 8 repetições.',
    noExercises,
    [],
  );
  assert.equal(result.source, 'general-plan');
  assert.match(result.answer, /nível intermediário/);
  assert.match(result.answer, /4 dias: superior\/inferior repetido 2x/);
  assert.match(result.answer, /Superior A/);
  assert.match(result.answer, /Inferior B/);
  assert.match(result.answer, /3–4 séries de 6–12 repetições/);
  assert.match(result.answer, /descanso de 60–120s, esforço RPE 7–9/);
  assert.match(result.answer, /10–16 séries semanais por grupo muscular/);
  assert.match(result.answer, /Proteína: 128–176 g\/dia/);
  assert.match(result.answer, /supino, você declarou 60 kg por 8 repetições/);
  assert.match(result.answer, /suba para ~62,5 kg/);
  assert.doesNotMatch(result.answer, /caminhada de 15 a 25 minutos/);
});

test('plano 2 dias, 30 min, halteres, emagrecer e joelho adapta tempo/exercícios/proteína', async () => {
  const result = await assistant.answer(
    'Quero um plano semanal completo para emagrecer. Treino em casa com halteres, só consigo dois dias por semana e 30 minutos por treino. Tenho 1,70m, 95 kg e dor no joelho.',
    noExercises,
    [],
  );
  assert.equal(result.source, 'general-plan');
  assert.match(result.answer, /2 dias: corpo todo A\/B/);
  assert.match(result.answer, /superséries antagonistas/);
  assert.match(result.answer, /agachamento goblet com halter|sentar e levantar de cadeira alta/);
  assert.match(result.answer, /Joelho: priorize amplitude confortável/);
  assert.match(result.answer, /evite salto e afundo profundo/);
  assert.match(result.answer, /Proteína: 115–144 g\/dia/);
  assert.match(result.answer, /peso de referência de ~72 kg/);
  assert.doesNotMatch(result.answer, /209 g\/dia/);
});

test('plano 5 dias força avançado usa reps baixas, descanso longo e deload', async () => {
  const result = await assistant.answer(
    'Monte meu plano completo de força. Sou avançado, treino há 5 anos em academia, 5 dias por semana, 90 minutos por treino.',
    noExercises,
    [],
  );
  assert.match(result.answer, /5 dias: superior\/inferior \+ empurrar\/puxar\/pernas/);
  assert.match(result.answer, /3–5 séries de 3–6 repetições/);
  assert.match(result.answer, /descanso de 2–4 min nos básicos, esforço RPE 7–9/);
  assert.match(result.answer, /deload/);
  assert.match(result.answer, /48h/);
});

test('pergunta de progressão usa carga declarada e progressão dupla', async () => {
  const result = await assistant.answer(
    'Como faço a progressão de carga? Faço agachamento com 80 kg por 10 repetições e quero ganhar massa.',
    noExercises,
    [],
  );
  assert.equal(result.source, 'expert');
  assert.match(result.answer, /agachamento, você declarou 80 kg por 10 repetições/);
  assert.match(result.answer, /suba para ~85 kg/);
  assert.match(result.answer, /Progressão dupla/);
  assert.match(result.answer, /1–2 séries semanais por grupo/);
});

test('pergunta de proteína ajusta pela altura quando IMC está alto', async () => {
  const result = await assistant.answer(
    'Quantas gramas de proteína por dia? Tenho 1,70m, 95 kg e quero emagrecer.',
    noExercises,
    [],
  );
  assert.equal(result.source, 'expert');
  assert.match(result.answer, /115–144 g\/dia/);
  assert.match(result.answer, /1,6–2 g\/kg/);
  assert.doesNotMatch(result.answer, /152–190|209/);
});

test('recuperação considera sono curto e dor muscular declarados', async () => {
  const result = await assistant.answer(
    'Estou com dor muscular, durmo 5 horas e treino 5 dias por semana para ganhar massa. Como fica minha recuperação?',
    noExercises,
    [],
  );
  assert.equal(result.source, 'expert');
  assert.match(result.answer, /dormir cerca de 5h/);
  assert.match(result.answer, /reduza 20–30% das séries/);
  assert.match(result.answer, /dor muscular\/cansaço acumulado/);
  assert.match(result.answer, /72h/);
});

test('divisão e prescrição respondem aos dias/objetivo informados', async () => {
  const result = await assistant.answer(
    'Sou iniciante, quero saúde, consigo 3 dias por semana e 45 minutos por treino. Qual divisão, quantas séries, repetições, descanso e RPE?',
    noExercises,
    [],
  );
  assert.equal(result.source, 'expert');
  assert.match(result.answer, /3 dias: corpo todo A\/B\/A/);
  assert.match(result.answer, /2–3 séries de 8–15 repetições/);
  assert.match(result.answer, /descanso de 60–90s, esforço RPE 6–8/);
});

test('capacidade maior muda a prescrição em vez de repetir 2x5', async () => {
  const result = await assistant.answer(
    'Monte um plano de treino completo. Consigo fazer 30 flexões e 40 abdominais, treino em casa sem equipamento, 3 dias por semana.',
    noExercises,
    [],
  );
  assert.match(result.answer, /30 flexões e 40 abdominais/);
  assert.match(result.answer, /flexões 3 séries de 12 repetições/);
  assert.match(result.answer, /abdominais 3 séries de 12 repetições/);
  assert.doesNotMatch(result.answer, /flexões 2 séries de 5/);
});

test('restrições de lombar e ombro trocam exercícios e dão critério de segurança', async () => {
  const result = await assistant.answer(
    'Monte um plano semanal completo em academia, 4 dias por semana. Tenho dor na lombar e dor no ombro.',
    noExercises,
    [],
  );
  assert.match(result.answer, /restrições: lombar sensível, ombro sensível/);
  assert.match(result.answer, /ponte de glúteo\/hip thrust leve/);
  assert.match(result.answer, /pegada neutra em amplitude sem dor/);
  assert.match(result.answer, /Lombar: evite carga pesada saindo do chão/);
  assert.match(result.answer, /Ombro: pegada neutra/);
});

test('perfis diferentes geram respostas diferentes e específicas', async () => {
  const a = await assistant.answer('Monte um plano completo: iniciante, em casa sem equipamento, 2 dias por semana, 30 minutos por treino, objetivo saúde.', noExercises, []);
  const b = await assistant.answer('Monte um plano completo: avançado, academia, 5 dias por semana, 90 minutos por treino, objetivo força.', noExercises, []);
  assert.notEqual(a.answer, b.answer);
  assert.match(a.answer, /2 dias: corpo todo A\/B/);
  assert.match(b.answer, /5 dias: superior\/inferior/);
  assert.match(a.answer, /RPE 6–8/);
  assert.match(b.answer, /RPE 7–9/);
});
