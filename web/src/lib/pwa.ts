/** Installable app support: service worker, "Install app" prompt, and home-screen (standalone) detection. */
import { useEffect, useState } from "react";

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => { /* app still works without it */ }); });
}

export const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.matchMedia?.("(display-mode: window-controls-overlay)").matches || (navigator as any).standalone === true;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> }
let deferred: BeforeInstallPromptEvent | null = null;
const subs = new Set<() => void>();
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e as BeforeInstallPromptEvent; subs.forEach((f) => f()); });
window.addEventListener("appinstalled", () => { deferred = null; subs.forEach((f) => f()); });

/** "native": the browser can show its install dialog; "ios": show Add-to-Home-Screen steps; null: already installed or not supported. */
export function useInstall(): { kind: "native" | "ios" | null; install: () => Promise<void> } {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  if (isStandalone()) return { kind: null, install: async () => {} };
  if (deferred) return { kind: "native", install: async () => { const d = deferred!; await d.prompt(); await d.userChoice.catch(() => null); deferred = null; subs.forEach((f) => f()); } };
  if (isIOS()) return { kind: "ios", install: async () => {} };
  return { kind: null, install: async () => {} };
}

/** True while the device has no internet connection. */
export function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return on;
}

/** Opens a print page: a new tab in the browser; inside the installed app, the same window (so it never leaves the app). */
export function openPrintPage(path: string) {
  if (isStandalone()) window.location.assign(path);
  else window.open(path, "_blank", "noopener");
}
/** Close button on print pages: closes the tab, or goes back inside the installed app. */
export function closePrintPage() {
  if (isStandalone() || window.history.length > 1 && !window.opener) {
    if (window.history.length > 1) { window.history.back(); return; }
    window.location.assign("/");
    return;
  }
  window.close();
  setTimeout(() => { if (!window.closed) window.location.assign("/"); }, 150);
}
