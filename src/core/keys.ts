import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cubeadeDir } from './config.js';

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  key: string;          // only returned once on creation
  createdAt: string;
  lastUsedAt?: string;
  revoked?: boolean;
}

interface StoredKey {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  createdAt: string;
  lastUsedAt?: string;
  revoked?: boolean;
}

function filePath(): string {
  return path.join(cubeadeDir(), 'api-keys.json');
}

function read(): StoredKey[] {
  try {
    return JSON.parse(fs.readFileSync(filePath(), 'utf8')) as StoredKey[];
  } catch {
    return [];
  }
}

function write(keys: StoredKey[]): void {
  fs.mkdirSync(cubeadeDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath(), JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
}

function hash(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function listKeys(): ApiKeyRecord[] {
  return read().map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    key: '',
    createdAt: k.createdAt,
    lastUsedAt: k.lastUsedAt,
    revoked: k.revoked,
  }));
}

export function createKey(name = 'Agent'): ApiKeyRecord {
  const key = 'cba_' + crypto.randomBytes(24).toString('hex');
  const rec: StoredKey = {
    id: crypto.randomBytes(6).toString('hex'),
    name: String(name).slice(0, 60) || 'Agent',
    prefix: key.slice(0, 11),
    hash: hash(key),
    createdAt: new Date().toISOString(),
  };
  const keys = read();
  keys.push(rec);
  write(keys);
  return { id: rec.id, name: rec.name, prefix: rec.prefix, key, createdAt: rec.createdAt };
}

export function revokeKey(id: string): boolean {
  const keys = read();
  const k = keys.find((x) => x.id === id);
  if (!k) return false;
  k.revoked = true;
  write(keys);
  return true;
}

/** Verify an incoming request's key. Returns true if no active keys exist (open mode), or if a valid key was supplied. */
export function verifyKey(provided: string | undefined): boolean {
  const keys = read().filter((k) => !k.revoked);
  if (keys.length === 0) return true; // no keys configured -> open local mode
  if (!provided) return false;
  const h = hash(provided);
  const match = keys.find((k) => k.hash === h);
  if (!match) return false;
  match.lastUsedAt = new Date().toISOString();
  write(keys);
  return true;
}

/** First valid key (used to embed an access token into generated Agent prompts). */
export function activeKey(): string | null {
  const keys = read().filter((k) => !k.revoked);
  return keys.length ? keys[0].prefix : null; // only prefix; full key is shown once at creation
}
