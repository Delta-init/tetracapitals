import { toast } from 'sonner';

/*
 * The demo (2026-12-23): somebody who came from Root's demo is signed in here as the super admin of a made-up CS
 * Portal. Same website; their sign-in says "demo", and everything the app asks then goes to the demo inside the
 * backend (backend/src/demo) instead of the live one. Read from the sign-in on every call, so a page can never be
 * left asking the wrong one. The live API refuses a demo sign-in, and the demo refuses a live one.
 */
export const DEMO_BASE = '/api/in-demo';

export function isDemoToken(token) {
  if (!token) return false;
  try {
    const part = token.split('.')[1] ?? '';
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).demo === true;
  } catch {
    return false;
  }
}

/** Is whoever is signed in on this browser a demo visitor. */
export const inDemo = () => { try { return isDemoToken(localStorage.getItem('st_token')); } catch { return false; } };

/** What goes before a backend path for this person: nothing, or the demo's door. */
export const demoBase = () => (inDemo() ? DEMO_BASE : '');

/** For a button that would call somebody or open another system: in the demo, says so, and true. */
export function stoppedInDemo() {
  if (!inDemo()) return false;
  toast.info("This is a demo, so it doesn't call anyone or open other systems.");
  return true;
}
