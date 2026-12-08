import React, { useEffect, useRef, useState } from 'react';
import { Track } from 'livekit-client';
import { useLocalParticipant } from '@livekit/components-react';
import { BackgroundProcessor, supportsBackgroundProcessors } from '@livekit/track-processors';

// ---------------------------------------------------------------------------------------------
// Themes are painted on a canvas once (no image files to ship) and used as the virtual background.
// ---------------------------------------------------------------------------------------------
const W = 960;
const H = 540;

function paint(draw) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  draw(ctx);
  return canvas.toDataURL('image/jpeg', 0.86);
}
function linear(ctx, stops, x0 = 0, y0 = 0, x1 = 0, y1 = H) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([at, color]) => g.addColorStop(at, color));
  return g;
}
function rect(ctx, fill, x, y, w, h) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
function circle(ctx, fill, x, y, r) { ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }

export const THEMES = [
  {
    id: 'classroom', label: 'Classroom',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#e9e1d0'], [1, '#cfc4ad']]), 0, 0, W, H);
      rect(ctx, '#8a5a34', 150, 70, 660, 300);
      rect(ctx, linear(ctx, [[0, '#2f5b49'], [1, '#234637']]), 168, 88, 624, 264);
      ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      [[210, 150, 520, 150], [210, 195, 600, 195], [210, 240, 440, 240], [520, 300, 700, 300]].forEach(([a, b, c, d]) => { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke(); });
      rect(ctx, '#b99a6b', 150, 372, 660, 14);
      rect(ctx, '#7b5a3a', 0, 470, W, 70);
      rect(ctx, '#f0eadb', 60, 120, 60, 70); rect(ctx, '#f6c85f', 70, 130, 40, 50);
    },
  },
  {
    id: 'library', label: 'Library',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#4a3524'], [1, '#2e2016']]), 0, 0, W, H);
      const colors = ['#b23a48', '#3d6fa5', '#d9a441', '#4f8a5b', '#7a4e9a', '#c97a3b', '#2e8b8b', '#8c2f39'];
      for (let shelf = 0; shelf < 4; shelf++) {
        const y = 20 + shelf * 128;
        rect(ctx, '#6d4a2c', 0, y + 104, W, 16);
        let x = 14;
        let i = shelf * 3;
        while (x < W - 30) {
          const bw = 18 + ((i * 7) % 20); const bh = 66 + ((i * 13) % 34);
          rect(ctx, colors[i % colors.length], x, y + 104 - bh, bw, bh);
          rect(ctx, 'rgba(255,255,255,.22)', x + 3, y + 104 - bh + 8, bw - 6, 3);
          x += bw + 3; i++;
        }
      }
    },
  },
  {
    id: 'office', label: 'Modern office',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#eef2f7'], [1, '#d6dde8']]), 0, 0, W, H);
      rect(ctx, '#9cc7ec', 560, 60, 330, 250);
      rect(ctx, linear(ctx, [[0, '#bfe0f7'], [1, '#e7f3fc']]), 570, 70, 310, 230);
      rect(ctx, '#e9eef5', 722, 70, 6, 230); rect(ctx, '#e9eef5', 570, 182, 310, 6);
      rect(ctx, '#c8b08a', 0, 400, W, 140);
      rect(ctx, '#a68d66', 0, 400, W, 10);
      rect(ctx, '#ffffff', 90, 190, 150, 12); rect(ctx, '#ffffff', 90, 238, 110, 12);
      circle(ctx, '#4f8a5b', 330, 330, 34); rect(ctx, '#8a5a34', 312, 354, 36, 46);
    },
  },
  {
    id: 'sunset', label: 'Sunset',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#2b2f77'], [0.45, '#c2547a'], [0.75, '#f59e5b'], [1, '#fcd27a']]), 0, 0, W, H);
      circle(ctx, '#fff1b8', 480, 330, 70);
      ctx.fillStyle = '#4a2a58'; ctx.beginPath(); ctx.moveTo(0, 540); ctx.lineTo(0, 400); ctx.quadraticCurveTo(220, 320, 420, 420); ctx.quadraticCurveTo(650, 340, 960, 430); ctx.lineTo(960, 540); ctx.fill();
      ctx.fillStyle = '#2d1a3b'; ctx.beginPath(); ctx.moveTo(0, 540); ctx.lineTo(0, 470); ctx.quadraticCurveTo(300, 420, 520, 480); ctx.quadraticCurveTo(760, 430, 960, 490); ctx.lineTo(960, 540); ctx.fill();
    },
  },
  {
    id: 'ocean', label: 'Ocean',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#8fd3f4'], [0.5, '#e5f6fd'], [0.5, '#4fb6d9'], [1, '#12537e']]), 0, 0, W, H);
      circle(ctx, '#fff6c4', 770, 110, 46);
      ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 4;
      for (let row = 0; row < 5; row++) {
        ctx.beginPath();
        for (let x = 0; x <= W; x += 20) { const y = 300 + row * 48 + Math.sin(x / 38 + row) * 8; x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
        ctx.stroke();
      }
    },
  },
  {
    id: 'forest', label: 'Forest',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#cdeedb'], [1, '#7fc59a']]), 0, 0, W, H);
      const tree = (x, base, h, color) => {
        rect(ctx, '#5b3a22', x - 8, base - 40, 16, 40);
        for (let k = 0; k < 3; k++) {
          const top = base - 40 - h + k * (h / 3.2); const bottom = top + h / 2.2; const half = 34 + k * 18;
          ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x - half, bottom); ctx.lineTo(x + half, bottom); ctx.closePath(); ctx.fill();
        }
      };
      [80, 250, 430, 610, 790, 910].forEach((x, i) => tree(x, 470 + (i % 2) * 20, 250 + (i % 3) * 25, i % 2 ? '#2f7d4f' : '#246b43'));
      rect(ctx, '#3d8a55', 0, 470, W, 70);
    },
  },
  {
    id: 'night', label: 'Night sky',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#070b24'], [1, '#26336b']]), 0, 0, W, H);
      for (let i = 0; i < 130; i++) circle(ctx, `rgba(255,255,255,${0.35 + ((i * 37) % 60) / 100})`, (i * 197) % W, (i * 89) % 420, 0.8 + ((i * 13) % 20) / 14);
      circle(ctx, '#f6f1d3', 790, 120, 44); circle(ctx, '#070b24', 810, 108, 38);
      ctx.fillStyle = '#0b1230'; ctx.beginPath(); ctx.moveTo(0, 540); ctx.lineTo(0, 440); ctx.lineTo(160, 380); ctx.lineTo(300, 450); ctx.lineTo(470, 360); ctx.lineTo(640, 450); ctx.lineTo(800, 390); ctx.lineTo(960, 450); ctx.lineTo(960, 540); ctx.fill();
    },
  },
  {
    id: 'gradient', label: 'Violet glow',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#4c8dff'], [1, '#9b5de5']], 0, 0, W, H), 0, 0, W, H);
      circle(ctx, 'rgba(255,255,255,.14)', 200, 140, 170); circle(ctx, 'rgba(255,255,255,.1)', 760, 400, 220);
    },
  },
  {
    id: 'peach', label: 'Soft peach',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#ffe3d1'], [1, '#f7b6c2']], 0, 0, W, H), 0, 0, W, H);
      circle(ctx, 'rgba(255,255,255,.35)', 720, 150, 150); circle(ctx, 'rgba(255,255,255,.25)', 180, 420, 190);
    },
  },
  {
    id: 'slate', label: 'Dark studio',
    draw: (ctx) => {
      rect(ctx, linear(ctx, [[0, '#2a3142'], [1, '#10141f']]), 0, 0, W, H);
      const g = ctx.createRadialGradient(480, 220, 20, 480, 220, 420); g.addColorStop(0, 'rgba(120,160,255,.28)'); g.addColorStop(1, 'rgba(120,160,255,0)');
      rect(ctx, g, 0, 0, W, H);
    },
  },
];

const themeCache = new Map();
export function themeImage(id) {
  if (!themeCache.has(id)) {
    const theme = THEMES.find((t) => t.id === id);
    if (!theme) return null;
    themeCache.set(id, paint(theme.draw));
  }
  return themeCache.get(id);
}

export const BLUR_LEVELS = [{ id: 'light', label: 'Light blur', radius: 6 }, { id: 'strong', label: 'Strong blur', radius: 18 }];

// ---------------------------------------------------------------------------------------------
// Hook: keeps the chosen effect applied to the teacher's / student's own camera track so everyone
// in the class sees it. It re-applies after the camera is turned off and on again.
// ---------------------------------------------------------------------------------------------
export function useCameraBackground() {
  const { localParticipant, isCameraEnabled } = useLocalParticipant();
  const [effect, setEffect] = useState({ type: 'none' });
  const [status, setStatus] = useState({ busy: false, error: '' });
  const processorRef = useRef(null);
  const appliedKey = useRef('');
  const supported = typeof window !== 'undefined' && supportsBackgroundProcessors();

  const key = effect.type === 'blur' ? `blur-${effect.radius}` : effect.type === 'image' ? `image-${effect.id}` : 'none';

  useEffect(() => {
    if (!supported) return undefined;
    const track = localParticipant?.getTrackPublication(Track.Source.Camera)?.track;
    if (!track) { appliedKey.current = ''; return undefined; }
    let cancelled = false;
    (async () => {
      const current = track.getProcessor?.();
      if (effect.type === 'none') {
        if (current) { setStatus({ busy: true, error: '' }); try { await track.stopProcessor(); } catch {} }
        processorRef.current = null; appliedKey.current = 'none';
        if (!cancelled) setStatus({ busy: false, error: '' });
        return;
      }
      if (current && current === processorRef.current && appliedKey.current === key) return;
      setStatus({ busy: true, error: '' });
      try {
        const options = effect.type === 'blur'
          ? { mode: 'background-blur', blurRadius: effect.radius }
          : { mode: 'virtual-background', imagePath: effect.url };
        if (current && current === processorRef.current) await processorRef.current.switchTo(options);
        else {
          const processor = BackgroundProcessor(options);
          await track.setProcessor(processor);
          processorRef.current = processor;
        }
        appliedKey.current = key;
        if (!cancelled) setStatus({ busy: false, error: '' });
      } catch (error) {
        appliedKey.current = '';
        if (!cancelled) setStatus({ busy: false, error: error?.message || 'Could not apply the background. Check your internet connection and try again.' });
      }
    })();
    return () => { cancelled = true; };
  }, [key, effect, isCameraEnabled, localParticipant, supported]);

  return { effect, setEffect, status, supported, cameraOn: isCameraEnabled };
}

// ---------------------------------------------------------------------------------------------
// Panel with "None", blur and theme choices (plus an own-picture option).
// ---------------------------------------------------------------------------------------------
export function BackgroundPanel({ background, onClose }) {
  const { effect, setEffect, status, supported, cameraOn } = background;
  const fileRef = useRef(null);
  const [thumbs, setThumbs] = useState({});
  const [customUrl, setCustomUrl] = useState('');

  useEffect(() => {
    let alive = true;
    // Paint thumbnails one by one so opening the panel never freezes the page.
    (async () => {
      for (const theme of THEMES) {
        if (!alive) return;
        const url = themeImage(theme.id);
        setThumbs((old) => ({ ...old, [theme.id]: url }));
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => () => { if (customUrl) URL.revokeObjectURL(customUrl); }, [customUrl]);

  function pickCustom(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !/^image\//.test(file.type)) return;
    const url = URL.createObjectURL(file);
    setCustomUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
    setEffect({ type: 'image', id: 'custom', url });
  }

  return (
    <section className="yoom-bg-panel" aria-label="Camera background">
      <header>
        <h3>Camera background</h3>
        <button type="button" onClick={onClose} aria-label="Close background options">✕</button>
      </header>
      {!supported && <p className="yoom-bg-note is-warn">This browser can’t change camera backgrounds. Please use a recent Chrome, Edge or Safari.</p>}
      {supported && !cameraOn && <p className="yoom-bg-note">Choose a look now — it is applied as soon as you turn your camera on.</p>}
      {status.busy && <p className="yoom-bg-note">Applying background…</p>}
      {status.error && <p className="yoom-bg-note is-warn">{status.error}</p>}
      <div className="yoom-bg-grid">
        <button type="button" disabled={!supported} className={`yoom-bg-tile plain ${effect.type === 'none' ? 'active' : ''}`} onClick={() => setEffect({ type: 'none' })}>
          <span className="yoom-bg-thumb"><i className="bi bi-slash-circle" /></span><b>None</b>
        </button>
        {BLUR_LEVELS.map((level) => (
          <button type="button" key={level.id} disabled={!supported} className={`yoom-bg-tile ${effect.type === 'blur' && effect.radius === level.radius ? 'active' : ''}`} onClick={() => setEffect({ type: 'blur', radius: level.radius })}>
            <span className={`yoom-bg-thumb blur-${level.id}`}><i className="bi bi-person-fill" /></span><b>{level.label}</b>
          </button>
        ))}
        {THEMES.map((theme) => (
          <button type="button" key={theme.id} disabled={!supported || !thumbs[theme.id]} className={`yoom-bg-tile ${effect.type === 'image' && effect.id === theme.id ? 'active' : ''}`}
            onClick={() => setEffect({ type: 'image', id: theme.id, url: themeImage(theme.id) })}>
            <span className="yoom-bg-thumb" style={thumbs[theme.id] ? { backgroundImage: `url(${thumbs[theme.id]})` } : undefined} /><b>{theme.label}</b>
          </button>
        ))}
        <button type="button" disabled={!supported} className={`yoom-bg-tile ${effect.type === 'image' && effect.id === 'custom' ? 'active' : ''}`} onClick={() => fileRef.current?.click()}>
          <span className="yoom-bg-thumb" style={customUrl ? { backgroundImage: `url(${customUrl})` } : undefined}>{!customUrl && <i className="bi bi-image" />}</span><b>My picture</b>
        </button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickCustom} />
    </section>
  );
}
