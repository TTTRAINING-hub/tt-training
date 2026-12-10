# DEPLOY — TT Training: colocar o app no ar de graça

> **Custo para colocar no ar: R$ 0.** Nada precisa ser pago antes do primeiro
> cliente pagar. Nenhum cartão é necessário para os planos gratuitos abaixo.
> Este documento é o passo a passo para publicar o código em
> `~/workspace/goals/ft-training/deploy/`.

## 1. A stack (tudo gratuito)

| Camada | Serviço | Plano | Custo |
|---|---|---|---|
| Backend + frontend | **Render** — Web Service | Free | **US$ 0/mês** |
| Banco de dados | **Supabase** — Postgres | Free | **US$ 0/mês** |
| Endereço inicial | Subdomínio `*.onrender.com` | incluído | **US$ 0** |
| Domínio próprio (depois) | Registro.br — `tttraining.com.br` | — | ~R$ 40/ano (só quando quiser) |

Um único serviço no Render roda o backend (Node.js + Express) e serve o
frontend. O banco é o Postgres gratuito do Supabase. Não há outro custo.

### Por que não Railway, Vercel ou Fly.io?
- **Railway**: não tem mais plano gratuito — só US$ 5 de crédito de teste.
- **Vercel**: o frontend seria grátis, mas o backend precisaria de outro
  serviço; dois deploys para manter.
- **Fly.io**: tem cota gratuita (máquina + volume), mas exige cartão de
  crédito no cadastro e deploy por linha de comando — mais complexo.
- **Render + Supabase**: cadastro sem cartão nos dois planos gratuitos,
  deploy pelo painel web, sem linha de comando.

## 2. O que é grátis, quais os limites, e quando começaria a custar

### Render — plano Free (o app em si)
- **Grátis**: 750 horas/mês (suficiente para 1 serviço ligado 24h = ~720h),
  512 MB de RAM, deploy automático a cada push no GitHub, HTTPS incluído,
  domínio próprio sem custo extra.
- **Limites**: o serviço **hiberna após 15 minutos sem acesso** — o primeiro
  acesso depois de um tempo parado demora ~30–60 segundos para acordar
  (depois disso, navega normal). Sem disco persistente (não precisamos: os
  dados vivem no Supabase). Sem suporte a tarefas agendadas.
- **Quando custaria**: plano Starter, **US$ 7/mês**, quando quiserem acabar
  com a hibernação (serviço sempre acordado). Só vale a pena depois dos
  primeiros clientes pagantes.

### Supabase — plano Free (o banco)
- **Grátis**: banco Postgres de **500 MB**, até 50 mil usuários ativos/mês,
  2 GB de transferência, backups semanais, SSL obrigatório.
- **Limites**: o projeto **pausa após 7 dias sem nenhuma atividade** e pode
  ser reativado de graça no painel com um clique. 500 MB é muito para o
  começo (o catálogo de 120 exercícios ocupa kilobytes; cada aluno com
  treinos e avaliações ocupa poucos KB).
- **Quando custaria**: plano Pro, **US$ 25/mês**, quando o banco passar de
  500 MB, quando precisarem de backup diário ou de mais transferência.
  Para dezenas de personais e centenas de alunos, o Free dura meses.

### Domínio
- **Grátis para começar**: usar o endereço `https://tt-training.onrender.com`
  (o nome exato sai na hora de criar o serviço). O Felipe e os alunos abrem
  no celular normalmente.
- **Depois do primeiro pagamento**: registrar `tttraining.com.br` no
  Registro.br (~R$ 40/ano) e apontar para o Render (seção 6). A
  disponibilidade do domínio ainda **não foi confirmada** (ver seção 7) —
  confirmar no Registro.br antes de registrar.

## 3. O que o Flavio e o Felipe precisam fazer pessoalmente

Nada aqui pode ser feito por terceiros sem as contas deles. São 3 cadastros
gratuitos, sem cartão:

1. **Conta no GitHub** (github.com) — para guardar o código e o Render ler
   de lá. Criar conta, criar um repositório chamado `tt-training` e subir a
   pasta `deploy/` (o passo a passo exato está na seção 4).
2. **Conta no Supabase** (supabase.com) — criar o projeto e copiar a
   `DATABASE_URL` (seção 5).
3. **Conta no Render** (render.com) — criar o Web Service ligado ao
   repositório do GitHub (seção 5).

Depois disso, o Flavio cria a **primeira conta de personal dentro do app**
— essa conta vira automaticamente o **dono da plataforma** (é ele quem
libera as assinaturas após receber o Pix). O Felipe cria a conta de personal
dele em seguida e testa com os alunos da Diamond Health.

**O que NÃO precisa para ir ao ar**: CNPJ, conta Apple Developer, conta
Google Play, termos/LGPD (são pendências do plano, para resolver antes de
vender em escala — ver `../escopo-mvp.md`), gateway de pagamento (a cobrança
é via Pix manual com liberação pelo dono, como no plano).

## 4. Subir o código para o GitHub (uma vez)

No computador, dentro da pasta do projeto:

```bash
cd ~/workspace/goals/ft-training/deploy
git init
git add .
git commit -m "TT Training MVP"
git branch -M main
git remote add origin https://github.com/<usuario-do-github>/tt-training.git
git push -u origin main
```

(Se o GitHub pedir login, usar o token pessoal gerado em
Settings → Developer settings → Personal access tokens.)

> O arquivo do banco local (`server/data/tt-training.db`) e o `.env` **não**
> vão para o GitHub — já estão no `.gitignore` do projeto.

## 5. Criar o banco (Supabase) e o serviço (Render)

### 5.1 Supabase — 5 minutos
1. Entrar em supabase.com → **New project**.
2. Nome: `tt-training`; senha do banco: gerar uma forte e guardar.
3. Região: **South America (São Paulo)**.
4. Criar o projeto e aguardar ~1 minuto.
5. Em **Project Settings → Database → Connection string**, copiar a string
   do **Transaction pooler (porta 6543)** — ela começa com
   `postgresql://postgres.[ref]:<senha>@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`.
   Essa é a `DATABASE_URL`. Guardar com cuidado (é a senha do banco).

### 5.2 Render — 10 minutos
1. Entrar em render.com → **New → Web Service** → conectar o GitHub e
   escolher o repositório `tt-training`.
2. Configurar:
   - **Name**: `tt-training`
   - **Region**: Oregon (ou a mais próxima; tanto faz para o começo)
   - **Branch**: `main`
   - **Root Directory**: `server` (o repositório tem `server/` e `public/` na raiz)
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Plan**: **Free**
3. Em **Environment Variables**, adicionar:
   - `DATABASE_URL` = a string copiada do Supabase (passo 5.1)
   - `SESSION_SECRET` = qualquer frase longa e aleatória (ex.: 32 caracteres;
     gerar em https://www.random.org/strings/ ou `openssl rand -hex 32`)
   - `OWNER_PIX_KEY` = a chave Pix do Flavio (exibida na tela de assinatura)
   - `OWNER_PIX_NAME` = nome que aparece no Pix (ex.: Flavio)
4. **Create Web Service**. O primeiro deploy leva alguns minutos. Quando o
   status ficar **Live**, o endereço será algo como
   `https://tt-training.onrender.com`.

Na primeira inicialização o servidor cria as tabelas e semeia sozinho o
catálogo de 120 exercícios e os 5 modelos de treino. Essa primeira subida
demora ~15 segundos antes de abrir a porta — é normal; as próximas são
rápidas porque a semeadura é idempotente.

## 6. Apontar o domínio próprio (só depois do primeiro pagamento)

1. Registrar `tttraining.com.br` no Registro.br (~R$ 40/ano).
2. No painel do Render, em **Settings → Custom Domain → Add Custom Domain**,
   digitar `tttraining.com.br` (e `www.tttraining.com.br`).
3. O Render mostra os registros DNS (tipo CNAME) para criar no painel do
   Registro.br. Propagação: de minutos a algumas horas.
4. O HTTPS é emitido automaticamente pelo Render, sem custo.

## 7. Verificação de domínio (10/12/2026)

- **`tttraining.com.br`**: a consulta direta ao RDAP do Registro.br foi
  bloqueada (HTTP 403) e a busca web **não encontrou nenhum site ativo**
  nesse endereço. Isso **não prova** que está livre — a disponibilidade só
  é confirmada na consulta whois do Registro.br
  (https://registro.br/tecnologia/ferramentas/whois/) antes de registrar.
- **`tttraining.app`**: a busca web **não encontrou nenhum site ativo**
  nesse endereço. Há um "TT Training Tracker" em TestFlight (pilates/tenis/
  padel, de outra empresa) — nome parecido, produto diferente, sem relação
  com este projeto. Disponibilidade também só se confirma no registrador.
- **INPI**: consulta oficial (BuscaWeb) ainda pendente — fazer antes de
  investir em marca e domínio.

## 8. Teste de fumaça depois do deploy

Com o endereço no ar (ex.: `https://tt-training.onrender.com`):

```bash
# 1. A página abre
curl -s -o /dev/null -w "%{http_code}\n" https://tt-training.onrender.com/
# 2. Catálogo (sem login, rota pública de leitura)
curl -s https://tt-training.onrender.com/api/exercises | head -c 300
```

Depois, no celular: criar a conta do dono (Flavio) → criar conta do Felipe
(personal) → Felipe cadastra 1 aluno → aplica o modelo Iniciante → aluno
entra com a senha temporária, troca a senha e executa o treino. Se esse
fluxo funciona, o app está vendável.

## 9. Checklist de ida ao ar

- [ ] Código no GitHub
- [ ] Projeto no Supabase criado + `DATABASE_URL` copiada
- [ ] Web Service no Render criado (plano Free) + variáveis de ambiente
- [ ] Primeiro deploy com status **Live**
- [ ] Conta do dono (Flavio) criada no app
- [ ] Fluxo do teste de fumaça (seção 8) funcionando
- [ ] Felipe testando com 1 aluno real
- [ ] (Depois do 1º pagamento) domínio `tttraining.com.br` registrado e apontado
- [ ] (Depois, antes da escala) CNPJ, termos de uso, política de privacidade e LGPD
