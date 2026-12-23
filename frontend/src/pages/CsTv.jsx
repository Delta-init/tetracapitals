import { useCallback, useEffect, useState } from 'react';
import CsTvBoard from '@/components/cstv/CsTvBoard';
import { apiUrl } from '@/api/base44Client';
import { inDemo } from '@/lib/demo';
import { setOwnVoice } from '@/components/cstv/saleAnnouncement';

/* ────────────────────────────────────────────────────────────────────────────
   The CS TV board for the office screens (the user, 2026-10-22) — the Root
   portal's Sales TV, ported (components/cstv). Open, no sign-in and no secret
   (the user, 2026-10-22): /cs/dubai or /cs/bangalore.
   Turns 0 / 90 / 180 / 270° for a screen on its side (?rotate=, the header's
   button or the R key — remembered on that screen).
   backend functions/csTv.ts (GET /api/public/cs-tv).
──────────────────────────────────────────────────────────────────────────── */

const ROT_KEY = 'cs_tv_rotate';
// The office TVs' photos and videos (2026-11-02) come from the Root portal: its overlay plays the ones a root admin
// chose for this TV, then the board for its minute, and again. Nothing chosen, or Root unreachable: the board as before.
const ROOT_API = (import.meta.env.VITE_ROOT_API_URL || 'https://root-api-sales-crm.deltainstitutions.com').replace(/\/+$/, '');

export default function CsTv() {
  const p = new URLSearchParams(window.location.search);
  // /cs/dubai or /cs/bangalore (the user, 2026-10-22); /tv/cs/<location> and ?location= still work.
  const fromPath = window.location.pathname.toLowerCase().split('/').filter(Boolean).find(x => x === 'dubai' || x === 'bangalore');
  const location = (fromPath || p.get('location')) === 'bangalore' ? 'bangalore' : 'dubai';
  const [rotate, setRotate] = useState(() => {
    const fromUrl = Number(p.get('rotate'));
    if (p.has('rotate') && [0, 90, 180, 270].includes(fromUrl)) return fromUrl;
    try { const v = Number(localStorage.getItem(ROT_KEY)); return [0, 90, 180, 270].includes(v) ? v : 0; } catch { return 0; }
  });

  useEffect(() => { document.title = `CS TV — ${location === 'bangalore' ? 'Bangalore' : 'Dubai'}`; }, [location]);
  // Root's photos and videos for this TV (cs-dubai / cs-bangalore), turned with the board.
  useEffect(() => {
    if (inDemo()) return; // real photos and videos, not for the demo
    const s = document.createElement('script');
    s.async = true;
    s.src = `${ROOT_API}/api/v1/public/tv/overlay.js?screen=cs-${location}`;
    document.body.appendChild(s);
  }, [location]);
  useEffect(() => { document.documentElement.setAttribute('data-tv-rotate', String(rotate)); }, [rotate]);
  // Each payment said in the owner's own voice when the API has it (2026-10-26); the browser's voice otherwise.
  useEffect(() => {
    const idOf = (sale) => encodeURIComponent(sale.test ? 'test' : sale.id);
    setOwnVoice(
      (sale) => apiUrl(`/api/public/cs-tv/voice?location=${location}&id=${idOf(sale)}`),
      (sale) => apiUrl(`/api/public/cs-tv/voice-plan?location=${location}&id=${idOf(sale)}`),
    );
    return () => setOwnVoice(null);
  }, [location]);

  const turn = useCallback(() => setRotate(r => {
    const next = (r + 90) % 360;
    try { localStorage.setItem(ROT_KEY, String(next)); } catch { /* not kept */ }
    return next;
  }), []);
  useEffect(() => {
    const key = (e) => { if (e.key === 'r' || e.key === 'R') turn(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [turn]);

  const fetcher = useCallback(async () => {
    const res = await fetch(apiUrl(`/api/public/cs-tv?location=${location}`), { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || body?.message || `The board answered ${res.status}`);
    return body;
  }, [location]);

  const side = rotate % 180 !== 0;
  const frame = { position: 'fixed', top: '50%', left: '50%', width: side ? '100vh' : '100vw', height: side ? '100vw' : '100vh', transform: `translate(-50%, -50%) rotate(${rotate}deg)` };
  return (
    <div className="fixed inset-0 overflow-hidden" style={{ background: '#0f0a07' }}>
      <div style={frame}>
        <CsTvBoard fetcher={fetcher} location={location} rotate={rotate} onRotate={turn} />
      </div>
      {inDemo() && <p className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-amber-400 px-3 py-0.5 text-xs font-semibold text-black">Demo: everything here is made up</p>}
    </div>
  );
}
