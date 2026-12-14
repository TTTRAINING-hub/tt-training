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
(teste grátis 21 dias → depois assina: Essencial R$ 39; Pro R$ 59;
Academia R$ 99; sem plano grátis fixo) e liberação de assinatura pelo dono após confirmação do Pix.
Tema escuro + vermelho vivo (#E50914).

## Monetização (14/12/2026, corrigida no mesmo dia)

Regra do Flavio: **nenhum recurso é travado** — a receita vem só da ficha.
Vídeo não é ficha.

- **Recursos livres para todos** (personal em teste/assinando e aluno sem plano
  inclusive): catálogo completo com 504 vídeos, Assistente TT (só dá dicas
  de treino e dieta, não monta ficha), dieta com check-in, chat e check-in.
  As IAs que montam treino/dieta são ferramentas do personal, livres em
  qualquer plano; gerar não entrega nada ao aluno.
- **Personal/academia**: teste grátis de 21 dias com tudo liberado;
  depois, Essencial R$ 39 (até 25 alunos), Pro R$ 59 (até 60) ou
  Academia R$ 99–149 (ilimitado + gestão da equipe). **Não existe plano
  grátis fixo** (decisão de 14/12/2026, para impedir várias contas com
  e-mails diferentes): teste vencido sem assinar = conta do personal
  bloqueada até assinar (403 `SUBSCRIPTION_REQUIRED` na gestão; ele só
  vê planos e pede liberação). Os alunos continuam executando o treino
  que já têm e os dados ficam guardados. O dono nunca bloqueia.
- **CPF único por conta**: cadastro de personal e de aluno exige CPF
  válido (dígitos verificadores), guardado só com dígitos e único entre
  personais e alunos (409 `CPF_IN_USE`). Contas antigas sem CPF completam
  ao entrar (403 `CPF_REQUIRED` na gestão; Painel do dono não bloqueia).
  CPF inteiro nunca é exposto; no máximo mascarado para o próprio dono.
- **Plano do Aluno**: R$ 29,90/mês — pacote mensal de ficha, 1 ficha nova
  por ciclo de 30 dias. Não destrava recurso nenhum (já são livres).
- **Ficha**: entregar treino novo (manual, modelo pronto, duplicar ou
  gerado por IA e aplicado) consome a ficha do aluno e abre janela de 7
  dias para montar os treinos A/B/C da mesma ficha. Editar treino existente
  nunca consome. **Não existe ficha grátis**: aluno novo não ganha crédito
  inicial e créditos iniciais não usados da versão anterior são removidos
  na migração do seed (crédito pago e ficha já entregue não são tocados).
  Sem ficha disponível: 403 `FICHA_REQUIRED` com o convite do pacote
  mensal/avulsa. Aluno não gera ficha para si mesmo.
- **Ficha avulsa**: R$ 79,90, vendida pelo personal (70% dele = R$ 55,93,
  30% da TT Training = R$ 23,97). Fluxo manual: aluno ou personal registra
  o pedido, o Pix vai para a plataforma e **só o dono libera** o crédito no
  Painel do dono (evita crédito grátis). O painel mostra pedidos,
  assinantes, vendas, totais e quanto repassar a cada personal. Sem
  gateway ainda.
- Tabelas (migração aditiva no seed): `student_subscription_requests`,
  `ficha_credits`, `ficha_sales`; colunas `students.plan_paid_until` e
  `students.ficha_window_until`.
