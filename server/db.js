// db.js — Camada de banco de dados do TT Training.
//
// O mesmo código roda em dois modos, escolhidos pela presença de DATABASE_URL:
//  - COM DATABASE_URL: PostgreSQL (pacote `pg`) — banco gratuito do Supabase em produção.
//  - SEM DATABASE_URL: SQLite embutido do Node (`node:sqlite`) — arquivo local,
//    usado para desenvolvimento e testes, sem instalar nada.
//
// Regras para o SQL escrito no resto do código:
//  - Sempre usar placeholders `$1, $2, ...` (estilo Postgres). No modo SQLite eles
//    são traduzidos para `?` em ordem.
//  - Datas são sempre strings ISO (new Date().toISOString()), iguais nos dois bancos.
//  - Booleanos são passados como true/false e convertidos para 1/0 no SQLite.

const path = require('path');
const fs = require('fs');

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const isPostgres = Boolean(DATABASE_URL);

let pool = null;
let sqlite = null;

if (isPostgres) {
  // Supabase (e outros Postgres gerenciados) exigem TLS.
  const precisaSsl = /supabase\.co|neon\.tech|render\.com|sslmode=require/i.test(DATABASE_URL);
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: precisaSsl ? { rejectUnauthorized: false } : false,
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = process.env.SQLITE_PATH || path.join(__dirname, 'data', 'tt-training.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON');
}

// Traduz placeholders $1, $2, ... para ? (ordem preservada).
function toSqliteSql(sql) {
  return sql.replace(/\$(\d+)/g, '?');
}

// Normaliza parâmetros para o SQLite: boolean -> 1/0, undefined -> null.
function normalizeParams(params) {
  if (isPostgres) return params;
  return params.map((p) => {
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p === undefined) return null;
    return p;
  });
}

// Retorna todas as linhas (array de objetos).
async function query(sql, params = []) {
  if (isPostgres) {
    const res = await pool.query(sql, params);
    return res.rows;
  }
  return sqlite.prepare(toSqliteSql(sql)).all(...normalizeParams(params));
}

// Retorna a primeira linha ou undefined.
async function get(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0];
}

// Executa INSERT/UPDATE/DELETE. Retorna { changes, lastID }.
// Para INSERT com RETURNING id, lastID vem da linha retornada.
async function run(sql, params = []) {
  if (isPostgres) {
    const res = await pool.query(sql, params);
    return {
      changes: res.rowCount,
      lastID: res.rows && res.rows[0] ? res.rows[0].id : null,
    };
  }
  const stmt = sqlite.prepare(toSqliteSql(sql));
  if (/RETURNING/i.test(sql)) {
    const row = stmt.get(...normalizeParams(params));
    return { changes: row ? 1 : 0, lastID: row ? row.id : null };
  }
  const info = stmt.run(...normalizeParams(params));
  return { changes: info.changes, lastID: Number(info.lastInsertRowid) };
}

// Executa SQL livre (DDL). Aceita vários comandos separados por ; no SQLite.
async function exec(sql) {
  if (isPostgres) {
    await pool.query(sql);
    return;
  }
  sqlite.exec(sql);
}

// Executa fn(tx) dentro de uma transação. `tx` tem query/get/run com a mesma
// assinatura das funções deste módulo.
async function withTransaction(fn) {
  if (isPostgres) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx = {
        query: async (sql, params = []) => (await client.query(sql, params)).rows,
        get: async (sql, params = []) => (await client.query(sql, params)).rows[0],
        run: async (sql, params = []) => {
          const r = await client.query(sql, params);
          return { changes: r.rowCount, lastID: r.rows && r.rows[0] ? r.rows[0].id : null };
        },
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  sqlite.exec('BEGIN');
  try {
    const result = await fn({ query, get, run });
    sqlite.exec('COMMIT');
    return result;
  } catch (err) {
    sqlite.exec('ROLLBACK');
    throw err;
  }
}

async function close() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
}

module.exports = { isPostgres, query, get, run, exec, withTransaction, close };
