# TT Training — código-fonte implantável

App para personal trainers (Flavio e Felipe Torres), reconstruído como código
independente para hospedagem real — o app do Muse não pode ser exportado nem
ter link público, por isso este diretório é a versão "de verdade".

## Estrutura

```
deploy/
├── DEPLOY.md            # passo a passo para publicar (Render + Supabase, tudo grátis)
├── README.md            # este arquivo
├── public/              # frontend (SPA vanilla: index.html, styles.css, app.js, logo.webp)
└── server/              # backend Node.js + Express + Postgres (Supabase) / SQLite local
    ├── server.js        # entrada: semeia o banco e serve API + frontend
    ├── db.js            # Postgres (DATABASE_URL) ou SQLite local (sem DATABASE_URL)
    ├── auth.js          # tokens de sessão, middlewares
    ├── plans.js         # planos, taxas e regras de entitlement
    ├── routes.js        # toda a API REST sob /api
    ├── seed.js          # DDL + semeadura do catálogo e dos modelos
    ├── package.json     # express, pg, bcryptjs
    ├── .env.example     # variáveis de ambiente (PORT, DATABASE_URL, SESSION_SECRET, OWNER_PIX_KEY)
    ├── README.md        # como rodar local
    └── data/
        ├── exercises.json   # 504 exercícios reais (do catálogo da Fase 0)
        └── templates.json   # 5 modelos de treino (13 treinos, 87 itens)
```

## Rodar local (teste)

```bash
cd server
npm install
npm start          # usa SQLite local (data/tt-training.db), sem instalar nada
# abrir http://localhost:3000
```

## Publicar

Seguir [DEPLOY.md](sandbox://workspace/goals/ft-training/deploy/DEPLOY.md) — GitHub →
Supabase (banco grátis) → Render (serviço grátis). Custo para ir ao ar: **R$ 0**.

## O que o app faz

Login de personal e aluno (senha temporária + troca obrigatória), resumo do
personal, alunos, biblioteca de 504 exercícios com vídeo do YouTube, ficha
do exercício com troca de vídeo pelo personal, montador de treinos, 5 modelos
prontos aplicáveis em um clique, execução de treino com timer de descanso,
evolução e avaliações, financeiro com cobranças Pix/cartão, trava de planos
(teste grátis 21 dias → Grátis até 3 alunos; Essencial R$ 39; Pro R$ 59;
Academia R$ 99) e liberação de assinatura pelo dono após confirmação do Pix.
Tema escuro + vermelho vivo (#E50914).
