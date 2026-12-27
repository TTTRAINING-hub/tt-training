// server.js — Ponto de entrada do backend do TT Training.
//
//  - Sem DATABASE_URL: usa SQLite local (data/tt-training.db), sem instalar nada.
//  - Com DATABASE_URL: usa PostgreSQL (Supabase, gratuito).
// Na inicialização, cria as tabelas e semeia o catálogo (504 exercícios) e os
// 5 modelos de treino a partir de ./data/*.json (idempotente).

const express = require('express');
const path = require('path');
const { seed } = require('./seed');
const routes = require('./routes');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const app = express();
// Vídeo próprio do personal vai em base64 dentro do JSON (até 20 MB de
// arquivo ≈ 27 MB de texto): só essa rota aceita corpo grande. O resto da
// API continua com o limite de 1 MB de sempre.
app.use('/api/exercise-videos', express.json({ limit: '30mb' }));
app.use(express.json({ limit: '1mb' }));

// API
app.use('/api', routes);

// Front-end estático (quando existir) + fallback SPA.
app.use(express.static(PUBLIC_DIR));
app.use((req, res) => {
  const index = path.join(PUBLIC_DIR, 'index.html');
  res.sendFile(index, (err) => {
    if (err) res.status(404).json({ error: 'NOT_FOUND', message: 'Rota não encontrada.' });
  });
});

// Erros de JSON inválido e erros gerais, sempre no formato { error, message }.
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'INVALID_JSON', message: 'O corpo da requisição não é um JSON válido.' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'FILE_TOO_LARGE',
      message: 'Arquivo muito grande. O vídeo próprio pode ter até 20 MB. Grave um vídeo mais curto (cerca de 60 segundos) ou diminua a qualidade da câmera.',
    });
  }
  console.error('[tt-training]', err);
  return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Erro interno do servidor.' });
});

async function start() {
  const counts = await seed();
  console.log(`[tt-training] Banco pronto: ${counts.exercises} exercícios, ${counts.templates} modelos.`);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[tt-training] Servidor no ar em http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error('[tt-training] Falha ao iniciar:', err);
  process.exit(1);
});
