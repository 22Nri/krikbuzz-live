'use strict';
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env file: use real env vars */ }
const env = process.env;

if (!env.JWT_SECRET && env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set in production');

module.exports = {
  root,
  port: Number(env.PORT ?? 3000),
  jwtSecret: env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
  adminEmail: (env.ADMIN_EMAIL || '').toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
  dbFile: env.DB_FILE ? path.resolve(root, env.DB_FILE) : path.join(root, 'data', 'krikbuzz.db'),
  ballIntervalMs: Math.min(Number(env.BALL_INTERVAL_MS || 2500), 3000), // contract: at least 1 ball per 3 s
  simulator: env.SIMULATOR !== 'off',
  redisUrl: env.REDIS_URL || '',
  llm: {
    key: env.LLM_API_KEY || '',
    baseUrl: (env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    model: env.LLM_MODEL || 'openai/gpt-oss-20b',
    commentaryPerMin: Number(env.LLM_COMMENTARY_PER_MIN || 24),
    onlyWhenWatched: env.LLM_ONLY_WHEN_WATCHED !== 'false',
  },
};
