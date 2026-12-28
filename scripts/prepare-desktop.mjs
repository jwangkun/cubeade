#!/usr/bin/env node
// Stage the runtime payload (built daemon/CLI + production node_modules) into src-tauri/app
// so the bundled CubeADE.app can spawn the daemon without the repo checkout.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(root, 'src-tauri', 'app');

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true });
fs.copyFileSync(path.join(root, 'package.json'), path.join(stage, 'package.json'));
fs.copyFileSync(path.join(root, 'package-lock.json'), path.join(stage, 'package-lock.json'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cubeade-prod-'));
fs.copyFileSync(path.join(root, 'package.json'), path.join(tmp, 'package.json'));
fs.copyFileSync(path.join(root, 'package-lock.json'), path.join(tmp, 'package-lock.json'));
console.log('[prepare-desktop] installing production dependencies…');
execSync('npm ci --omit=dev --no-audit --no-fund --ignore-scripts', {
  cwd: tmp,
  stdio: 'inherit',
});
fs.cpSync(path.join(tmp, 'node_modules'), path.join(stage, 'node_modules'), { recursive: true });
fs.rmSync(tmp, { recursive: true, force: true });

function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}
const sizeMB = (dirSize(stage) / 1024 / 1024).toFixed(1);
console.log(`[prepare-desktop] staged ${stage} (${sizeMB}M)`);
