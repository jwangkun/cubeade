import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, jsonInit, type AgentItem, type Sandbox } from './api';
import { useI18n } from './i18n';
import type { ToastFn } from './App';
import CanvasWindow, { type CanvasWinState } from './CanvasWindow';
import { IconCanvas, IconRefresh, IconPlay, IconChevronLeft } from './ui';

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

/** Phyllotaxis layout: stable slot index → world position. */
function slotPos(i: number): { x: number; y: number } {
  const r = 26 * Math.sqrt(i + 0.6);
  const a = i * GOLDEN;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r };
}

function stateColor(state: string): string {
  switch (state) {
    case 'running':
      return '#3ee6ff';
    case 'creating':
      return '#ffb547';
    case 'paused':
      return '#f5c451';
    case 'error':
      return '#ff5f6d';
    default:
      return '#7c8aa5';
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function makeGlowSprite(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  const [r, gr, b] = hexToRgb(color);
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, `rgba(${r},${gr},${b},0.85)`);
  grad.addColorStop(0.28, `rgba(${r},${gr},${b},0.42)`);
  grad.addColorStop(0.62, `rgba(${r},${gr},${b},0.1)`);
  grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

interface CNode {
  slot: number;
  id: string;
  sb: Sandbox;
  birth: number;
  exitAt: number | null;
}

const SPRITE_COLORS: Record<string, string> = {
  running: '#3ee6ff',
  creating: '#ffb547',
  paused: '#f5c451',
  error: '#ff5f6d',
  other: '#7c8aa5',
};
function spriteKey(state: string): string {
  return state in SPRITE_COLORS ? state : 'other';
}

export default function CanvasView(props: { agents: AgentItem[]; toast: ToastFn; onBack: () => void }) {
  const { t, lang } = useI18n();
  const langRef = useRef<'zh' | 'en'>(lang);
  langRef.current = lang;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const [list, setList] = useState<Sandbox[]>([]);
  const [wins, setWins] = useState<CanvasWinState[]>([]);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchCount, setBatchCount] = useState('100');
  const [batchSrc, setBatchSrc] = useState('');
  const [batch, setBatch] = useState<{ busy: boolean; done: number; total: number }>({ busy: false, done: 0, total: 0 });

  const nodesRef = useRef<Map<string, CNode>>(new Map());
  const freeSlotsRef = useRef<number[]>([]);
  const nextSlotRef = useRef(0);
  const camRef = useRef({ x: 0, y: 0, k: 1 });
  const tgtRef = useRef({ x: 0, y: 0, k: 1 });
  const autoFitRef = useRef(true);
  const hoverRef = useRef<CNode | null>(null);
  const mouseRef = useRef<{ x: number; y: number; inside: boolean }>({ x: 0, y: 0, inside: false });
  const spriteRef = useRef<Record<string, HTMLCanvasElement>>({});
  const starsRef = useRef<{ x: number; y: number; r: number; ph: number; sp: number }[]>([]);
  const winsRef = useRef<CanvasWinState[]>([]);
  const firstLoadRef = useRef(true);
  const widRef = useRef(0);
  const winsKeyRef = useRef('');
  // sandboxes that were just created / newly discovered — their windows open automatically, tiled on the canvas
  const AUTO_MAX = 6;
  const autoQueueRef = useRef<Sandbox[]>([]);
  const autoBusyRef = useRef(false);
  // area left visible on the canvas when windows are tiled around it (hole = cell 0 of the tile grid)
  const holeRef = useRef<{ x: number; y: number; w: number; h: number }>({ x: 0, y: 0, w: 1280, h: 800 });
  // smoothed view centre (canvas pans smoothly whenever the visible hole moves)
  const ctrRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; sx: number; sy: number; t: number; moved: boolean } | null>(null);

  useEffect(() => {
    winsRef.current = wins;
    winsKeyRef.current = wins.map((w) => w.sbId).join(',');
  }, [wins]);

  // build glow sprites once
  useEffect(() => {
    const out: Record<string, HTMLCanvasElement> = {};
    for (const [k, c] of Object.entries(SPRITE_COLORS)) out[k] = makeGlowSprite(c);
    spriteRef.current = out;
    const stars: { x: number; y: number; r: number; ph: number; sp: number }[] = [];
    for (let i = 0; i < 90; i++) {
      stars.push({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.3, ph: Math.random() * TAU, sp: 0.4 + Math.random() * 1.1 });
    }
    starsRef.current = stars;
  }, []);

  const applyList = useCallback((incoming: Sandbox[]): Sandbox[] => {
    const nodes = nodesRef.current;
    const now = performance.now();
    const ids = new Set(incoming.map((s) => s.id));
    const fresh: Sandbox[] = [];
    for (const s of incoming) {
      const n = nodes.get(s.id);
      if (n) {
        n.sb = s;
        n.exitAt = null;
      } else {
        fresh.push(s);
      }
    }
    // 新沙箱按顺序一个一个“蹦”出来：单个间隔随批量大小自适应
    const stagger = fresh.length > 1 ? clamp(8000 / fresh.length, 55, 240) : 0;
    fresh.forEach((s, j) => {
      const slot = freeSlotsRef.current.length ? freeSlotsRef.current.pop()! : nextSlotRef.current++;
      nodes.set(s.id, { slot, id: s.id, sb: s, birth: now + 220 + j * stagger, exitAt: null });
    });
    for (const n of nodes.values()) {
      if (!ids.has(n.id) && n.exitAt === null) n.exitAt = now;
    }
    return fresh;
  }, []);

  const load = useCallback(async () => {
    try {
      const l = await api<Sandbox[]>('/sandboxes');
      const fresh = applyList(l);
      setList(l);
      firstLoadRef.current = false;
      if (fresh.length) {
        // newest first; keep only the latest AUTO_MAX pending auto-opens
        const q = autoQueueRef.current;
        for (const sb of fresh) if (!q.some((x) => x.id === sb.id)) q.push(sb);
        if (q.length > AUTO_MAX) q.splice(AUTO_MAX);
      }
    } catch {
      /* transient poll errors are ignored; next tick retries */
    }
  }, [applyList]);

  useEffect(() => {
    void load();
    const tm = window.setInterval(() => void load(), 1000);
    return () => window.clearInterval(tm);
  }, [load]);

  // default fork source
  useEffect(() => {
    if (!batchSrc || !list.some((s) => s.id === batchSrc && s.state === 'running')) {
      const r = list.find((s) => s.state === 'running' && s.id !== 'mock');
      if (r) setBatchSrc(r.id);
    }
  }, [list, batchSrc]);

  const stats = useMemo(() => {
    let running = 0;
    let creating = 0;
    let paused = 0;
    for (const s of list) {
      if (s.state === 'running') running++;
      else if (s.state === 'creating') creating++;
      else paused++;
    }
    return { total: list.length, running, creating, paused };
  }, [list]);

  const byId = useMemo(() => new Map(list.map((s) => [s.id, s])), [list]);
  const runningList = useMemo(() => list.filter((s) => s.state === 'running'), [list]);

  // ---------- main animation loop ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;

    const fitTarget = () => {
      const hole = holeRef.current;
      let maxR = 80;
      const nowT = performance.now();
      for (const n of nodesRef.current.values()) {
        if (nowT < n.birth) continue;
        const p = slotPos(n.slot);
        const d = Math.hypot(p.x, p.y);
        if (d > maxR) maxR = d;
      }
      const extent = maxR + 64;
      const holeW = Math.max(120, hole.w - 28);
      const holeH = Math.max(120, hole.h - 52);
      const k = clamp(Math.min(holeW, holeH) / (2 * extent) * 0.94, 0.08, 2.4);
      tgtRef.current.k = k;
      tgtRef.current.x = 0;
      tgtRef.current.y = 0;
    };

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (W === 0 || H === 0) return;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      const now = performance.now();

      if (autoFitRef.current) fitTarget();
      const cam = camRef.current;
      const tgt = tgtRef.current;
      const f = 0.09;
      cam.x += (tgt.x - cam.x) * f;
      cam.y += (tgt.y - cam.y) * f;
      cam.k = Math.exp(Math.log(cam.k) + (Math.log(tgt.k) - Math.log(cam.k)) * f);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);

      // background
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#050916');
      bg.addColorStop(0.5, '#081127');
      bg.addColorStop(1, '#0a1533');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      // soft radial bloom
      const bloom = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.62);
      bloom.addColorStop(0, 'rgba(48,110,255,0.16)');
      bloom.addColorStop(0.45, 'rgba(40,80,200,0.06)');
      bloom.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, W, H);
      // stars
      for (const st of starsRef.current) {
        const a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(now * 0.0011 * st.sp + st.ph));
        ctx.globalAlpha = a;
        ctx.fillStyle = '#9fc4ff';
        ctx.beginPath();
        ctx.arc(st.x * W, st.y * H, st.r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      const hole = holeRef.current;
      const ctr = ctrRef.current;
      const hcx = hole.x + hole.w / 2;
      const hcy = hole.y + hole.h / 2;
      ctr.x += (hcx - ctr.x) * f;
      ctr.y += (hcy - ctr.y) * f;
      const cx = ctr.x;
      const cy = ctr.y;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(cam.k, cam.k);
      ctx.translate(-cam.x, -cam.y);

      // radar rings
      const rings = [140, 300, 480, 700, 960, 1260, 1600];
      ctx.lineWidth = 1 / cam.k;
      for (let i = 0; i < rings.length; i++) {
        ctx.strokeStyle = `rgba(110,160,255,${0.055 - i * 0.006})`;
        ctx.beginPath();
        ctx.arc(0, 0, rings[i], 0, TAU);
        ctx.stroke();
      }
      // rotating dashed ring
      const rr = Math.max(140, 26 * Math.sqrt(Math.max(0, nextSlotRef.current) + 0.6) + 90);
      const rot = now * 0.00006;
      ctx.save();
      ctx.rotate(rot);
      ctx.strokeStyle = 'rgba(120,190,255,0.12)';
      ctx.lineWidth = 1.4 / cam.k;
      ctx.setLineDash([26, 22]);
      ctx.beginPath();
      ctx.arc(0, 0, rr, 0, TAU);
      ctx.stroke();
      ctx.restore();
      ctx.setLineDash([]);

      // view bounds in world space for culling
      const halfW = Math.max(cx, W - cx) / cam.k + 300;
      const halfH = Math.max(cy, H - cy) / cam.k + 300;
      const vx0 = cam.x - halfW;
      const vx1 = cam.x + halfW;
      const vy0 = cam.y - halfH;
      const vy1 = cam.y + halfH;

      const nodes = nodesRef.current;
      const sprites = spriteRef.current;
      const winsKey = new Set(winsKeyRef.current ? winsKeyRef.current.split(',') : []);
      const hoveredId = hoverRef.current?.id ?? null;

      // radial spokes (single path)
      ctx.beginPath();
      for (const n of nodes.values()) {
        if (now < n.birth || n.exitAt !== null) continue;
        const p = slotPos(n.slot);
        const app = clamp((now - n.birth) / 480, 0, 1);
        if (Math.abs(p.x) > halfW || Math.abs(p.y) > halfH) continue;
        ctx.moveTo(0, 0);
        ctx.lineTo(p.x * app, p.y * app);
      }
      ctx.strokeStyle = 'rgba(80,150,255,0.05)';
      ctx.lineWidth = 1 / cam.k;
      ctx.stroke();

      // nodes
      for (const n of [...nodes.values()]) {
        if (now < n.birth) {
          // still waiting for staggered birth
          continue;
        }
        const pos = slotPos(n.slot);
        // exit animation
        if (n.exitAt !== null) {
          const q = clamp((now - n.exitAt) / 420, 0, 1);
          if (q >= 1) {
            nodes.delete(n.id);
            freeSlotsRef.current.push(n.slot);
            continue;
          }
        }

        const age = now - n.birth;
        // 原地弹出：先鼓起再回弹（easeOutBack），不再从中心飞入
        const pIn = clamp(age / 480, 0, 1);
        const x = pos.x;
        const y = pos.y;
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;

        let scale = 0.05 + 0.95 * easeOutBack(pIn);
        let alpha = clamp(age / 140, 0, 1);
        if (n.exitAt !== null) {
          const q = clamp((now - n.exitAt) / 420, 0, 1);
          alpha *= 1 - q;
          scale *= 1 - 0.55 * q;
        }

        const state = n.sb.state;
        const color = stateColor(state);
        const sprite = sprites[spriteKey(state)];
        const creating = state === 'creating';
        const hot = hoveredId === n.id || winsKey.has(n.id);
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.0017 + n.slot * 1.31);
        const r = 10 * scale * (creating ? 1 : 1 + 0.05 * pulse);

        // glow
        const gr = r * 5.4;
        ctx.globalAlpha = alpha * (creating ? 0.55 + 0.35 * pulse : 0.42 + 0.22 * pulse);
        if (sprite) ctx.drawImage(sprite, x - gr, y - gr, gr * 2, gr * 2);

        // pop flash + burst ring + particles during first 800ms
        if (age < 800) {
          const t8 = age / 800;
          const pb = easeOutCubic(t8);
          const ba = (1 - t8) * 0.6;
          ctx.globalAlpha = ba;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8 / cam.k;
          ctx.beginPath();
          ctx.arc(x, y, 10 * scale * (1 + 3.6 * pb), 0, TAU);
          ctx.stroke();
          const [cr, cg, cb] = hexToRgb(color);
          ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
          const ang = n.slot * GOLDEN * 0.6 + 0.7;
          for (let i = 0; i < 6; i++) {
            const pa = ang + i * 1.0472 + age * 0.0012;
            const pd = 10 * (1.2 + 4.4 * pb);
            ctx.globalAlpha = ba * 0.95;
            ctx.beginPath();
            ctx.arc(x + Math.cos(pa) * pd, y + Math.sin(pa) * pd, 1.7 * Math.max(0.4, scale), 0, TAU);
            ctx.fill();
          }
        }

        // core
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.6, r * 0.56), 0, TAU);
        ctx.fill();

        // ring
        ctx.strokeStyle = 'rgba(235,248,255,0.78)';
        ctx.lineWidth = 1.35 / cam.k;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, r), 0, TAU);
        ctx.stroke();

        // creating: rotating spinner arcs
        if (creating) {
          const ra = now * 0.004 + n.slot;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.1 / cam.k;
          ctx.beginPath();
          ctx.arc(x, y, r * 1.7, ra, ra + 2.1);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y, r * 1.7, ra + Math.PI, ra + Math.PI + 1.3);
          ctx.stroke();
        }

        // hot highlight (hover / open window)
        if (hot) {
          ctx.strokeStyle = 'rgba(170,235,255,0.95)';
          ctx.lineWidth = 1.8 / cam.k;
          const hr = r * 2 + (2 + 2 * pulse) / cam.k;
          ctx.beginPath();
          ctx.arc(x, y, hr, 0, TAU);
          ctx.stroke();
        }

        // labels
        const showLabel = hot || nodes.size <= 40;
        if (showLabel && cam.k > 0.35) {
          const fs = 11.5 / cam.k;
          ctx.font = `600 ${fs}px -apple-system, "SF Pro Text", "PingFang SC", Inter, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = hot ? 'rgba(240,248,255,0.95)' : 'rgba(200,220,255,0.55)';
          ctx.globalAlpha = alpha;
          const label = n.sb.name.length > 18 ? n.sb.name.slice(0, 17) + '…' : n.sb.name;
          ctx.fillText(label, x, y + r + 5 / cam.k);
        }
      }

      ctx.restore();
      ctx.globalAlpha = 1;

      // ---- hover detection (screen coords) ----
      const m = mouseRef.current;
      let hovered: CNode | null = null;
      if (m.inside && !dragRef.current) {
        const wx = (m.x - cx) / cam.k + cam.x;
        const wy = (m.y - cy) / cam.k + cam.y;
        const hitR = Math.max(18, 22 / cam.k);
        let best = hitR * hitR;
        for (const n of nodes.values()) {
          if (now < n.birth || n.exitAt !== null) continue;
          const p = slotPos(n.slot);
          const dx = p.x - wx;
          const dy = p.y - wy;
          const d2 = dx * dx + dy * dy;
          if (d2 < best) {
            best = d2;
            hovered = n;
          }
        }
      }
      hoverRef.current = hovered;
      const tip = tipRef.current;
      if (tip) {
        if (hovered && m.inside) {
          const sb = hovered.sb;
          const stZh: Record<string, string> = { running: '运行中', paused: '已暂停', creating: '创建中', stopped: '已停止', error: '异常' };
          const stEn: Record<string, string> = { running: 'Running', paused: 'Paused', creating: 'Creating', stopped: 'Stopped', error: 'Error' };
          const stTxt = (langRef.current === 'zh' ? stZh : stEn)[sb.state] ?? sb.state;
          tip.textContent = `${sb.name}\n${stTxt} · ${sb.id.slice(0, 8)}…${sb.id.slice(-4)}${sb.template ? ' · ' + sb.template.slice(0, 20) : ''}`;
          tip.style.opacity = '1';
          const tx = Math.min(W - 250, m.x + 16);
          const ty = Math.min(H - 64, m.y + 18);
          tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
        } else {
          tip.style.opacity = '0';
        }
      }
      canvas.style.cursor = dragRef.current ? 'grabbing' : hovered ? 'pointer' : 'grab';
    };

    const loop = () => {
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ---------- pointer interaction ----------

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const openNodeAt = async (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const ctr = ctrRef.current;
      const cx = ctr.x;
      const cy = ctr.y;
      const cam = camRef.current;
      const wx = (mx - cx) / cam.k + cam.x;
      const wy = (my - cy) / cam.k + cam.y;
      const hitR = Math.max(18, 24 / cam.k);
      const now = performance.now();
      let best = hitR * hitR;
      let hit: CNode | null = null;
      for (const n of nodesRef.current.values()) {
        if (now < n.birth || n.exitAt !== null) continue;
        const p = slotPos(n.slot);
        const dx = p.x - wx;
        const dy = p.y - wy;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          hit = n;
        }
      }
      if (!hit) return;
      const sb = hit.sb;
      if (winsRef.current.some((w) => w.sbId === sb.id)) return;
      // 默认打开：有桌面（Xvfb + x11vnc + websockify 在运行）就开桌面，否则开终端
      let tab: 'term' | 'vnc' = 'term';
      if (sb.state === 'running') {
        try {
          const st = await api<{ desktopRunning?: boolean }>(`/sandboxes/${sb.id}/desktop`);
          if (st.desktopRunning) tab = 'vnc';
        } catch {
          /* fall back to terminal */
        }
      }
      setWins((cur) => {
        if (cur.some((w) => w.sbId === sb.id)) return cur;
        return [...cur, { wid: ++widRef.current, sbId: sb.id, name: sb.name, tab }];
      });
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      dragRef.current = { x: e.clientX, y: e.clientY, sx: e.clientX - rect.left, sy: e.clientY - rect.top, t: performance.now(), moved: false };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      mouseRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top, inside: true };
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
        d.moved = true;
        autoFitRef.current = false;
      }
      if (d.moved) {
        const cam = camRef.current;
        const tgt = tgtRef.current;
        const ddx = dx / cam.k;
        const ddy = dy / cam.k;
        cam.x -= ddx;
        cam.y -= ddy;
        tgt.x -= ddx;
        tgt.y -= ddy;
        d.x = e.clientX;
        d.y = e.clientY;
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (!d.moved && performance.now() - d.t < 450) {
        void openNodeAt(e.clientX, e.clientY);
      }
    };
    const onLeave = () => {
      mouseRef.current.inside = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      autoFitRef.current = false;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const ctr = ctrRef.current;
      const cx = ctr.x;
      const cy = ctr.y;
      const tgt = tgtRef.current;
      const factor = Math.exp(-e.deltaY * 0.0013);
      const nk = clamp(tgt.k * factor, 0.08, 3.2);
      const wx = (mx - cx) / tgt.k + tgt.x;
      const wy = (my - cy) / tgt.k + tgt.y;
      tgt.k = nk;
      tgt.x = wx - (mx - cx) / nk;
      tgt.y = wy - (my - cy) / nk;
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  const zoomBy = (factor: number) => {
    autoFitRef.current = false;
    const tgt = tgtRef.current;
    tgt.k = clamp(tgt.k * factor, 0.08, 3.2);
  };
  const fitAll = () => {
    autoFitRef.current = true;
  };

  // ---------- auto-open windows for newly created sandboxes ----------
  useEffect(() => {
    const tm = window.setInterval(async () => {
      if (autoBusyRef.current) return;
      const q = autoQueueRef.current;
      if (!q.length) return;
      const sb = q.shift()!;
      if (winsRef.current.some((w) => w.sbId === sb.id)) return;
      autoBusyRef.current = true;
      // 默认打开：桌面在运行就开桌面，否则开终端
      let tab: 'term' | 'vnc' = 'term';
      if (sb.state === 'running') {
        try {
          const st = await api<{ desktopRunning?: boolean }>(`/sandboxes/${sb.id}/desktop`);
          if (st.desktopRunning) tab = 'vnc';
        } catch {
          /* fall back to terminal */
        }
      }
      autoBusyRef.current = false;
      setWins((cur) => {
        if (cur.some((w) => w.sbId === sb.id)) return cur;
        let next: CanvasWinState[] = [...cur, { wid: ++widRef.current, sbId: sb.id, name: sb.name, tab, auto: true }];
        const autos = next.filter((w) => w.auto);
        if (autos.length > AUTO_MAX) {
          const drop = new Set(autos.slice(0, autos.length - AUTO_MAX).map((w) => w.wid));
          next = next.filter((w) => !drop.has(w.wid));
        }
        return next;
      });
    }, 420);
    return () => window.clearInterval(tm);
  }, []);

  // ---------- batch create (fork chunks of 100) ----------
  const runBatch = async () => {
    const total = clamp(Math.floor(Number(batchCount) || 0), 1, 1000);
    const src = batchSrc || runningList[0]?.id;
    if (!src) {
      toast(t('请先启动一个运行中的沙箱作为克隆源', 'Start a running sandbox first to clone from'), 'err');
      return;
    }
    setBatch({ busy: true, done: 0, total });
    let done = 0;
    try {
      while (done < total) {
        const chunk = Math.min(100, total - done);
        const r = await api<{ sandboxId: string; error?: string }[]>(`/sandboxes/${src}/fork`, jsonInit('POST', { count: chunk }));
        const ok = r.filter((x) => x.sandboxId).length;
        done += ok;
        setBatch({ busy: true, done, total });
        await load();
        if (ok < chunk) {
          const err = r.find((x) => x.error)?.error;
          if (err) toast(err, 'err');
          break;
        }
      }
      toast(t(`批量创建完成：${done} / ${total}`, `Batch create finished: ${done} / ${total}`));
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBatch((b) => ({ ...b, busy: false }));
      void load();
    }
  };

  // ---------- window actions: all open windows are tiled across the canvas ----------
  const closeWin = (wid: number) => setWins((cur) => cur.filter((w) => w.wid !== wid));
  const tabWin = useCallback((wid: number, tab: 'term' | 'vnc') => {
    setWins((cur) => cur.map((w) => (w.wid === wid ? { ...w, tab } : w)));
  }, []);

  // viewport size for tiling
  const [vp, setVp] = useState({ w: typeof window !== 'undefined' ? window.innerWidth : 1280, h: typeof window !== 'undefined' ? window.innerHeight : 800 });
  useEffect(() => {
    const onR = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onR);
    return () => window.removeEventListener('resize', onR);
  }, []);

  // tile rects: with N open windows the area below the HUD is split into N+1 cells —
  // cell 0 stays transparent so the live canvas (nodes) is always visible & clickable,
  // cells 1..N host the tiled terminal / noVNC windows.
  const tiles = useMemo(() => {
    const n = wins.length;
    if (!n) return [{ x: 0, y: 0, w: vp.w, h: vp.h }];
    const GAP = 10;
    const TOP = 62;
    const SIDE = 10;
    const BOT = 10;
    const cells = n + 1;
    const cols = Math.ceil(Math.sqrt(cells));
    const rows = Math.ceil(cells / cols);
    const tw = Math.max(140, Math.floor((vp.w - SIDE * 2 - GAP * (cols - 1)) / cols));
    const th = Math.max(110, Math.floor((vp.h - TOP - BOT - GAP * (rows - 1)) / rows));
    const out: { x: number; y: number; w: number; h: number }[] = [];
    for (let i = 0; i < cells; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const inRow = Math.min(cols, cells - r * cols);
      const offset = ((cols - inRow) * (tw + GAP)) / 2;
      out.push({ x: Math.round(SIDE + offset + c * (tw + GAP)), y: Math.round(TOP + r * (th + GAP)), w: tw, h: th });
    }
    return out;
  }, [wins, vp]);

  useEffect(() => {
    holeRef.current = tiles[0];
  }, [tiles]);

  return (
    <div className="cv-root">
      <canvas ref={canvasRef} className="cv-canvas" />

      <div className="cv-hud cv-top drag-region">
        <div className="cv-brand">
          <button className="cv-btn cv-back" onClick={props.onBack} title={t('返回列表', 'Back to list')}>
            <IconChevronLeft size={16} />
          </button>
          <span className="cv-logo">
            <IconCanvas size={17} />
          </span>
          <span className="cv-title">{t('沙箱画布', 'Sandbox Canvas')}</span>
          <span className="cv-sub">CubeSandbox</span>
        </div>
        <div className="cv-stats">
          <span className="cv-stat">
            <i className="cv-dot running" />
            {t('运行中', 'Running')} <b>{stats.running}</b>
          </span>
          <span className="cv-stat">
            <i className="cv-dot creating" />
            {t('创建中', 'Creating')} <b>{stats.creating}</b>
          </span>
          <span className="cv-stat">
            <i className="cv-dot paused" />
            {t('已暂停', 'Paused')} <b>{stats.paused}</b>
          </span>
          <span className="cv-stat">
            <i className="cv-dot total" />
            {t('总计', 'Total')} <b>{stats.total}</b>
          </span>
        </div>
        <div className="cv-actions">
          <button className="cv-btn" onClick={() => zoomBy(1.25)} title={t('放大', 'Zoom in')}>+</button>
          <button className="cv-btn" onClick={() => zoomBy(0.8)} title={t('缩小', 'Zoom out')}>−</button>
          <button className="cv-btn" onClick={fitAll} title={t('适应画面', 'Fit to view')}>
            <IconRefresh size={13} />
          </button>
          {wins.length > 0 && (
            <button className="cv-btn" onClick={() => setWins([])} title={t('关闭所有窗口', 'Close all windows')}>
              {t('关闭窗口', 'Close windows')} ({wins.length})
            </button>
          )}
          <div className="cv-batch-anchor">
            <button className={`cv-btn cv-primary ${batchOpen ? 'active' : ''}`} onClick={() => setBatchOpen((v) => !v)}>
              <IconPlay size={12} />
              {t('批量创建', 'Batch create')}
            </button>
            {batchOpen && (
              <div className="cv-pop" onMouseDown={(e) => e.stopPropagation()}>
                <div className="cv-pop-title">{t('批量 Fork 沙箱', 'Batch fork sandboxes')}</div>
                <label className="cv-pop-label">{t('克隆源（运行中的沙箱）', 'Source (running sandbox)')}</label>
                <select className="cv-input" value={batchSrc} onChange={(e) => setBatchSrc(e.target.value)}>
                  {runningList.length === 0 && <option value="">{t('（暂无运行中的沙箱）', '(no running sandbox)')}</option>}
                  {runningList.slice(0, 200).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
                <label className="cv-pop-label">{t('数量（1 ~ 1000，按 100 一批调用 fork）', 'Count (1–1000, forks in chunks of 100)')}</label>
                <div className="cv-pop-row">
                  <input className="cv-input" type="number" min={1} max={1000} value={batchCount} onChange={(e) => setBatchCount(e.target.value)} disabled={batch.busy} />
                  <button className="cv-btn cv-primary" onClick={() => void runBatch()} disabled={batch.busy || runningList.length === 0}>
                    {batch.busy ? t('创建中…', 'Creating…') : t('开始创建', 'Start')}
                  </button>
                </div>
                <div className="cv-pop-hint">{t('新沙箱会从画布中心依次飞出并逐步铺开。', 'New sandboxes fly out from the center and spread across the canvas.')}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {(batch.busy || batch.done > 0) && (
        <div className="cv-progress">
          <div className="cv-progress-text">
            {batch.busy ? t('正在批量创建', 'Batch creating') : t('批量创建完成', 'Batch create done')} · {batch.done} / {batch.total}
          </div>
          <div className="cv-progress-bar">
            <div className="cv-progress-fill" style={{ width: `${batch.total ? Math.min(100, (batch.done / batch.total) * 100) : 0}%` }} />
          </div>
        </div>
      )}

      <div className="cv-hints">
        <span>{t('点击节点打开终端 / 桌面窗口', 'Click a node to open its terminal / desktop')}</span>
        <span>{t('拖拽平移', 'Drag to pan')}</span>
        <span>{t('滚轮缩放', 'Scroll to zoom')}</span>
      </div>

      <div ref={tipRef} className="cv-tip" />

      {wins.map((w, i) => (
        <CanvasWindow
          key={w.wid}
          win={w}
          rect={tiles[i + 1] ?? { x: 10, y: 62, w: 400, h: 300 }}
          sandbox={byId.get(w.sbId)}
          agents={props.agents}
          toast={props.toast}
          onClose={() => closeWin(w.wid)}
          onTab={(tab) => tabWin(w.wid, tab)}
          onResumed={() => void load()}
        />
      ))}
    </div>
  );
}
