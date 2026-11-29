'use strict';
// Settings from environment variables, optionally loaded from a .env file (never committed).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

const env = process.env;
let hostPassword = env.HOST_PASSWORD || '';
const generatedPassword = !hostPassword;
// Without a configured password, make a one-off random one (printed at startup) rather than leaving hosting open.
if (generatedPassword) hostPassword = crypto.randomBytes(6).toString('base64url');

module.exports = {
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  PORT: Number(env.PORT) || 3000,
  APP_NAME: (env.APP_NAME || 'Live Quiz').slice(0, 40),
  HOST_PASSWORD: hostPassword,
  GENERATED_PASSWORD: generatedPassword,
  PUBLIC_URL: (env.PUBLIC_URL || '').replace(/\/+$/, ''), // e.g. https://quiz.example.com
  REVEAL_MS: Number(env.REVEAL_MS) || 6000,
  LEADERBOARD_MS: Number(env.LEADERBOARD_MS) || 10000,
  MAX_GAMES: Number(env.MAX_GAMES) || 50,
  MAX_PLAYERS: Number(env.MAX_PLAYERS) || 500,
};
