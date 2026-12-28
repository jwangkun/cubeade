import type { Runtime } from './runtime.js';

/**
 * Idle auto-suspend + max-run policy, mirroring instabox's auto-suspend / max-run.
 * - autoSuspendMinutes > 0: pause a running sandbox after N idle minutes
 *   (idle = no exec / terminal / file / api activity tracked through the runtime).
 * - maxRunMinutes >= 0: pause a running sandbox after N minutes of runtime, activity or not.
 * Both timers restart after a pause/resume.
 */
export class PolicyEngine {
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(private rt: Runtime, private intervalMs = 20_000) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      for (const rec of this.rt.store.all()) {
        if (rec.state !== 'running') continue;
        let reason: string | undefined;
        if (rec.maxRunMinutes >= 0) {
          const since = rec.runningSince ? new Date(rec.runningSince).getTime() : new Date(rec.createdAt).getTime();
          if (now - since >= rec.maxRunMinutes * 60_000) reason = 'max-run';
        }
        if (!reason && rec.autoSuspendMinutes > 0) {
          const last = new Date(rec.lastActivityAt || rec.createdAt).getTime();
          if (now - last >= rec.autoSuspendMinutes * 60_000) reason = 'auto-suspend';
        }
        if (reason) {
          try {
            await this.rt.pause(rec.id, reason);
            console.log(`[cubeade] paused ${rec.name} (${reason})`);
          } catch (e: any) {
            console.warn(`[cubeade] failed to pause ${rec.name}: ${e?.message ?? e}`);
          }
          continue;
        }
        // Human took over the desktop: if they stop interacting for takeoverIdleSeconds,
        // hand control back to the agent (SIGCONT on the agent processes).
        if (rec.controller === 'human') {
          const idleSec = rec.takeoverIdleSeconds && rec.takeoverIdleSeconds >= 5 ? rec.takeoverIdleSeconds : 60;
          const baseIso = rec.lastHumanInputAt || rec.humanSince || rec.lastActivityAt || rec.createdAt;
          const last = new Date(baseIso).getTime();
          if (Number.isFinite(last) && now - last >= idleSec * 1000) {
            try {
              await this.rt.handoff(rec.id, 'agent');
              console.log(`[cubeade] desktop handed back to agent: ${rec.name} (idle)`);
            } catch (e: any) {
              console.warn(`[cubeade] failed to hand desktop back for ${rec.name}: ${e?.message ?? e}`);
            }
          }
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
