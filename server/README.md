# TT Training — Backend

Backend da plataforma para personal trainers (sócios: Flavio e Felipe Torres).
Stack 100% gratuita: **Node.js 20+ + Express + PostgreSQL (Supabase, plano
gratuito)**. Para desenvolvimento e testes locais, sem Postgres instalado, o
mesmo código roda com **SQLite embutido do Node** (`node:sqlite`).

## Como rodar localmente (SQLite, sem instalar nada)

```bash
cd deploy/server
npm install
node server.js
```

Na primeira inicialização o servidor:

1. Cria todas as tabelas (se ainda não existirem).
2. Semeia o catálogo com os **504 exercícios** de `data/exercises.json` e os
   **5 modelos de treino** de `data/templates.json` (idempotente, por id).
3. Sobe em `http://localhost:3000` (ou na porta da variável `PORT`).

O banco local fica em `data/tt-training.db` — ele **não é commitado**
(está no `.gitignore`). Para recomeçar do zero, apague o arquivo e suba o
servidor novamente.

## Como configurar o Postgres do Supabase (produção)

1. Crie um projeto gratuito em https://supabase.com (plano Free).
2. Em **Project Settings → Database**, copie a **Connection string** (URI).
3. Crie um arquivo `.env` a partir do `.env.example` e preencha:

```env
PORT=3000
DATABASE_URL=postgresql://postgres:SUA_SENHA@db.xxxxx.supabase.co:5432/postgres
SESSION_SECRET=um-segredo-longo-e-aleatorio
```

4. Suba o servidor (`node server.js`). As tabelas e o catálogo são criados
   automaticamente na primeira inicialização.

> Nunca commite o `.env` nem senhas. O `.env.example` é só o modelo.

## Autenticação

Sessão por token aleatório gravado no banco, válido por 30 dias. Enviar em
todas as chamadas autenticadas:

```
Authorization: Bearer <token>
```

- `POST /api/auth/register-trainer` — cadastra o personal. **O primeiro
  personal do sistema vira o dono (`is_owner=true`)**.
- `POST /api/auth/login` — procura em trainers e em students. Aluno com
  senha temporária recebe `mustChangePassword: true`.
- `GET /api/auth/me` — usuário + plano/entitlement.
- `POST /api/auth/change-password` — troca a senha (zera a troca obrigatória).

## Regras de plano (aplicadas no servidor)

| Situação | Limite de alunos ativos |
|---|---|
| Trial (21 dias desde o cadastro) | ilimitado |
| Plano pago vigente (`plan_paid_until` no futuro) | essencial: 25 · pro: 60 · academia: ilimitado |
| Bloqueado (trial vencido, sem plano pago) | gestão bloqueada até assinar; alunos executam o treino existente |

Ao criar ou reativar um aluno acima do limite, a API responde
`403 { "error": "LIMIT_REACHED", ... }`.

Preços: essencial R$ 39/mês (3900 cents) · pro R$ 59/mês (5900) ·
academia R$ 99/mês (9900). Taxas por cobrança (só registro, sem gateway):
Pix 1% + R$ 1,99 · cartão 4,99% + R$ 1,99. Ver `GET /api/plans`.

## Endpoints

| Método | Rota | Quem |
|---|---|---|
| POST | `/api/auth/register-trainer` | público |
| POST | `/api/auth/login` | público |
| GET | `/api/auth/me` | autenticado |
| POST | `/api/auth/change-password` | autenticado |
| GET | `/api/trainer/overview` | personal |
| POST/GET | `/api/students` | personal |
| GET/PUT | `/api/students/:id` | personal dono / próprio aluno (GET) |
| POST | `/api/students/:id/deactivate`, `/reactivate` | personal |
| GET | `/api/exercises?group=&q=` | autenticado |
| GET | `/api/exercises/:id` | autenticado |
| POST | `/api/exercises` | personal |
| PUT | `/api/exercises/:id/video` | personal (override de vídeo só p/ ele) |
| GET | `/api/templates` | autenticado |
| POST | `/api/templates/:id/apply` | personal |
| POST/GET | `/api/workouts` | personal / aluno (só os próprios) |
| GET/PUT/DELETE | `/api/workouts/:id` | dono |
| POST | `/api/workouts/:id/duplicate` | personal |
| POST/GET | `/api/sessions` | aluno (cria) / dono |
| GET | `/api/evolution/:studentId` | personal dono / próprio aluno |
| POST/GET | `/api/assessments` | personal / dono |
| GET | `/api/finance` | personal |
| POST | `/api/charges` | personal |
| POST | `/api/charges/:id/mark-paid`, `/mark-pending` | personal |
| GET | `/api/plans` | público |
| GET | `/api/subscription` | personal |
| POST | `/api/subscription/request` | personal |
| GET | `/api/owner/subscriptions` | dono |
| POST | `/api/owner/subscriptions/:id/release`, `/reject` | dono |

Erros sempre no formato `{ "error": "CODIGO", "message": "mensagem em pt-BR" }`.

## Arquivos

- `server.js` — Express, JSON, estático de `../public` + fallback SPA.
- `db.js` — escolhe Postgres (`pg`) ou SQLite (`node:sqlite`) pela presença
  de `DATABASE_URL`; traduz placeholders `$n` → `?` no SQLite.
- `auth.js` — sessões por token e middlewares (`requireAuth`,
  `requireTrainer`, `requireOwner`).
- `plans.js` — planos, preços, taxas e cálculo de entitlement.
- `routes.js` — todas as rotas da API.
- `seed.js` — DDL das tabelas + semeadura do catálogo e dos modelos.
- `data/exercises.json` — 504 exercícios com vídeo do YouTube.
- `data/templates.json` — 5 modelos de treino prontos.
