/**
 * Press and hold (Select Other): a left press held still for `HOLD_MS`
 * opens the list of everything under the pointer. A press that moves more
 * than `tolerance` pixels first is a drag, and one released first is a
 * click; once the list is open, the release clicks nothing.
 */
export const HOLD_MS = 500;

export class HoldGesture {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private at: { x: number; y: number } | null = null;
  /** True from the moment the list opens until the press is released. */
  opened = false;

  constructor(
    private readonly onHold: (x: number, y: number) => void,
    private readonly tolerance = 3,
    private readonly delay = HOLD_MS,
  ) {}

  down(x: number, y: number): void {
    this.cancel();
    this.opened = false;
    this.at = { x, y };
    this.timer = setTimeout(() => {
      this.timer = null;
      const at = this.at;
      if (!at) return;
      this.opened = true;
      this.onHold(at.x, at.y);
    }, this.delay);
  }

  move(x: number, y: number): void {
    if (this.timer && this.at && Math.hypot(x - this.at.x, y - this.at.y) > this.tolerance) this.cancel();
  }

  /** Ends the press; true when the list opened during it, so the release is no click. */
  up(): boolean {
    const opened = this.opened;
    this.cancel();
    this.opened = false;
    return opened;
  }

  /** Stops a hold that has not opened yet (the wheel, the pointer leaving the view). */
  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.at = null;
  }
}
