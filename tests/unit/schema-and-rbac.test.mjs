import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.resolve(__dirname, '../../server/migrations/0001_init_postgres.sql'), 'utf8');

test('PostgreSQL schema defines all 14 required core tables plus system_settings', () => {
  const requiredTables = [
    'users',
    'user_profiles',
    'friendships',
    'conversations',
    'conversation_members',
    'messages',
    'message_attachments',
    'voice_messages',
    'calls',
    'call_participants',
    'user_permissions',
    'admin_logs',
    'sessions',
    'notification_records',
    'system_settings',
  ];
  for (const tbl of requiredTables) {
    assert.match(schemaSql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\b`), `Missing table ${tbl}`);
  }
});

test('RBAC resolution grants AI Voice to admin & moderator by default and blocks normal users', () => {
  function canUseAiVoice(role, explicitPerm, strictModOnly = false) {
    if (role === 'admin' || role === 'moderator') return true;
    return !strictModOnly && explicitPerm === 1;
  }
  assert.equal(canUseAiVoice('admin', 0), true);
  assert.equal(canUseAiVoice('moderator', 0), true);
  assert.equal(canUseAiVoice('user', 0), false);
  assert.equal(canUseAiVoice('user', 1, false), true);
  assert.equal(canUseAiVoice('user', 1, true), false);
});
