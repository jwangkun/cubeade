import fs from 'node:fs';
import path from 'node:path';
import { statePath, cubeadeDir } from './config.js';
import type { SandboxRecord } from './types.js';

interface StateFile {
  sandboxes: SandboxRecord[];
}

export class Store {
  private sandboxes: SandboxRecord[] = [];

  constructor() {
    this.load();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as StateFile;
      this.sandboxes = Array.isArray(raw.sandboxes) ? raw.sandboxes : [];
    } catch {
      this.sandboxes = [];
    }
  }

  persist(): void {
    try {
      fs.mkdirSync(cubeadeDir(), { recursive: true, mode: 0o700 });
      const tmp = statePath() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ sandboxes: this.sandboxes } satisfies StateFile, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, statePath());
    } catch (e) {
      console.error('[cubeade] failed to persist state:', e);
    }
  }

  all(): SandboxRecord[] {
    return this.sandboxes;
  }

  byId(id: string): SandboxRecord | undefined {
    return this.sandboxes.find((s) => s.id === id);
  }

  byName(name: string): SandboxRecord | undefined {
    return this.sandboxes.find((s) => s.name === name);
  }

  /** Resolve by exact id, name, or unique id-prefix. */
  resolve(ref: string): SandboxRecord | undefined {
    const exact = this.byId(ref) ?? this.byName(ref);
    if (exact) return exact;
    const prefixed = this.sandboxes.filter((s) => s.id.startsWith(ref));
    return prefixed.length === 1 ? prefixed[0] : undefined;
  }

  upsert(rec: SandboxRecord): SandboxRecord {
    const i = this.sandboxes.findIndex((s) => s.id === rec.id);
    if (i >= 0) this.sandboxes[i] = rec;
    else this.sandboxes.push(rec);
    this.persist();
    return rec;
  }

  patch(id: string, patch: Partial<SandboxRecord>): SandboxRecord | undefined {
    const rec = this.byId(id);
    if (!rec) return undefined;
    Object.assign(rec, patch);
    this.persist();
    return rec;
  }

  remove(id: string): void {
    this.sandboxes = this.sandboxes.filter((s) => s.id !== id);
    this.persist();
  }

  touch(id: string): void {
    const rec = this.byId(id);
    if (rec) {
      rec.lastActivityAt = new Date().toISOString();
      this.persist();
    }
  }
}
