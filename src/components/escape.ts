/**
 * Escape for a menu or popover listening on the document: it closes what
 * is open and consumes the key (`preventDefault`), so the sketch, the
 * selection and the shell behind it leave the key alone.
 */
export function closeOnEscape(e: KeyboardEvent, close: () => void): void {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  e.preventDefault();
  close();
}

/**
 * Escape for what sits behind the menus (the sketch): `stepBack` runs only
 * when nothing in front consumed the key, and consumes it when it steps
 * back. True when it did.
 */
export function escapeBehind(e: KeyboardEvent, stepBack: () => boolean): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented || !stepBack()) return false;
  e.preventDefault();
  return true;
}
