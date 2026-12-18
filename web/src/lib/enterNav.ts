/**
 * Keyboard flow for the whole app: Enter moves to the next field, and Enter in the last field runs the
 * screen's main action (print, save, sign in…), like a desktop billing program.
 *
 * Rules
 * - Works inside the nearest pop-up, else the nearest <form>, else the page.
 * - In a multi-line text box too, Enter moves on; Shift+Enter adds a new line.
 * - Checkboxes and buttons are skipped when moving; Enter on a button presses it as usual.
 * - The main action is the button marked `data-enter-submit` (or, in a pop-up, its main button;
 *   in a form, the form's submit). Red "danger" buttons are never pressed by Enter.
 * - A field or area marked `data-enter="off"` keeps its own Enter behaviour.
 * - On phones the keyboard's Enter key shows "Next" or "Go" to match.
 */

const FIELD = "input, select, textarea";
const SKIP_TYPES = new Set(["hidden", "checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image"]);

function visible(el: HTMLElement) {
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden";
}

export function isNavField(el: Element | null): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  if (!el || !(el instanceof HTMLElement) || !el.matches(FIELD)) return false;
  const f = el as HTMLInputElement;
  if (f.disabled || f.readOnly || f.tabIndex < 0) return false;
  if (el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) return false;
  if (el.closest('[data-enter="skip"]')) return false;
  return visible(el);
}

/** The area Enter works in: open pop-up, else form, else marked area, else the page. */
export function enterScope(el: Element): HTMLElement {
  return (el.closest(".modal") || el.closest("form") || el.closest("[data-enter-scope]") || document.querySelector("main") || document.body) as HTMLElement;
}

function fieldsIn(scope: HTMLElement) {
  return Array.from(scope.querySelectorAll<HTMLElement>(FIELD)).filter(isNavField);
}

/** The first field that comes after `el` in the page order, within its scope. */
export function nextField(el: Element, scope = enterScope(el)): HTMLElement | null {
  for (const f of fieldsIn(scope)) {
    if (f === el) continue;
    if (el.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING && !el.contains(f)) return f;
  }
  return null;
}

/** The button Enter should press when there is no next field. */
export function submitButton(scope: HTMLElement): HTMLButtonElement | null {
  const ok = (b: HTMLButtonElement | null) => (b && !b.disabled && visible(b) && !b.classList.contains("btn-danger") ? b : null);
  const marked = Array.from(scope.querySelectorAll<HTMLButtonElement>("[data-enter-submit]")).map(ok).find(Boolean);
  if (marked) return marked;
  if (scope.classList.contains("modal")) return ok(scope.querySelector<HTMLButtonElement>(".modal-foot .btn-primary"));
  if (scope instanceof HTMLFormElement) return ok(scope.querySelector<HTMLButtonElement>('button[type="submit"]'));
  return null;
}

function focusField(f: HTMLElement) {
  f.focus();
  if (f instanceof HTMLInputElement && /^(text|search|tel|email|url|password|)$/.test(f.type)) {
    try { f.select(); } catch { /* some input types do not support selection */ }
  }
}

/** Move to the field after `el`, or to (not press) the main action when there is none. Used after picking a patient. */
export function advanceFrom(el: Element | null) {
  if (!el) return;
  const scope = enterScope(el);
  const n = nextField(el, scope);
  if (n) focusField(n);
  else submitButton(scope)?.focus();
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Enter" || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return;
  const t = e.target as HTMLElement | null;
  if (!t || t.closest('[data-enter="off"]')) return;

  // Enter with nothing focused (e.g. right after choosing a patient): press the page's main action.
  if (t === document.body || t === document.documentElement) {
    if (document.querySelector(".modal")) return;
    const b = submitButton((document.querySelector("main") || document.body) as HTMLElement);
    if (b) { e.preventDefault(); b.click(); }
    return;
  }
  if (!t.matches(FIELD)) return; // buttons, links, table rows keep their own Enter
  if (t instanceof HTMLTextAreaElement && t.closest('[data-enter="newline"]')) return; // long notes: Enter is a new line
  if (t instanceof HTMLInputElement && (SKIP_TYPES.has(t.type) && t.type !== "checkbox" && t.type !== "radio")) return;

  const scope = enterScope(t);
  const n = nextField(t, scope);
  e.preventDefault();
  if (n) { focusField(n); return; }
  const b = submitButton(scope);
  if (b) b.click();
  else if (scope instanceof HTMLFormElement) scope.requestSubmit();
  else return;
  focusFirstErrorSoon(scope, t);
}

/** If saving stopped on a mistake, put the cursor in the first field marked wrong. */
function focusFirstErrorSoon(scope: HTMLElement, from: HTMLElement) {
  setTimeout(() => {
    if (!scope.isConnected || (document.activeElement !== from && document.activeElement !== document.body)) return;
    const bad = scope.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (bad && isNavField(bad)) { bad.focus(); bad.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }, 250);
}

/** Phones: label the keyboard's Enter key "Next" or "Go" for the focused field. */
function onFocusIn(e: FocusEvent) {
  const t = e.target as HTMLElement | null;
  if (!t || !t.matches("input, textarea") || t.hasAttribute("data-enter-hint-fixed")) return;
  if (t instanceof HTMLTextAreaElement && t.closest('[data-enter="newline"]')) { t.enterKeyHint = "enter"; return; }
  if (!isNavField(t) || t.closest('[data-enter="off"]')) return;
  const scope = enterScope(t);
  t.enterKeyHint = nextField(t, scope) ? "next" : submitButton(scope) || scope instanceof HTMLFormElement ? "go" : "done";
}

let installed = false;
export function installEnterNavigation() {
  if (installed) return;
  installed = true;
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
}
