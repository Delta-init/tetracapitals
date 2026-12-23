import { useEffect } from 'react';
import { apiUrl } from '@/api/base44Client';
import { inDemo, stoppedInDemo } from '@/lib/demo';

/** Another system's address: the phone, WhatsApp, the LMS, a Meet, a payment page. This site and its own files are not. */
const elsewhere = (to) => {
  try {
    const url = new URL(to, window.location.href);
    return !['blob:', 'data:', 'about:'].includes(url.protocol) && ![window.location.origin, new URL(apiUrl('/'), window.location.href).origin].includes(url.origin);
  } catch {
    return false;
  }
};

/** Shown on every page of the demo (lib/demo.js), so made-up figures are never taken for real ones. Its links to other systems say so and stop. */
export default function DemoNotice() {
  const demo = inDemo();
  useEffect(() => {
    if (!demo) return undefined;
    const onClick = (e) => {
      const href = e.target?.closest?.('a[href]')?.getAttribute('href');
      if (href && elsewhere(href)) { e.preventDefault(); stoppedInDemo(); }
    };
    const open = window.open;
    window.open = (url, ...rest) => {
      if (url && elsewhere(String(url))) { stoppedInDemo(); return null; }
      return open.call(window, url, ...rest);
    };
    for (const kind of ['click', 'auxclick']) document.addEventListener(kind, onClick, true);
    return () => { window.open = open; for (const kind of ['click', 'auxclick']) document.removeEventListener(kind, onClick, true); };
  }, [demo]);
  if (!demo) return null;
  return (
    <div role="status" className="border-b border-amber-500/30 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-800">
      Demo: everything here is made up. Change anything you like; it starts afresh each day.
    </div>
  );
}
