'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const db = new DatabaseSync(config.dbFile);
db.exec(`
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  pass TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('fan','admin')));
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
  over INTEGER NOT NULL, data TEXT NOT NULL, commentary TEXT,
  PRIMARY KEY (match_id, seq));
CREATE INDEX IF NOT EXISTS balls_game ON balls (match_id, game, innings, over);
CREATE TABLE IF NOT EXISTS predictions (
  match_id TEXT NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL, over INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id), bucket TEXT NOT NULL,
  points INTEGER, runs INTEGER,
  UNIQUE (match_id, game, innings, over, user_id));
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL,
  text TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_hits (user_id INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chat_hits_user ON chat_hits (user_id, ts);
CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (match_id, game, innings));
`);

// Run fn atomically. IMMEDIATE takes the write lock first, so two instances cannot interleave.
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const cache = new Map();
function q(sql) {
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
}

module.exports = { db, q, tx };
