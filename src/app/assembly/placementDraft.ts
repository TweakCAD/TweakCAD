/**
 * A free instance's placement as typed in the Move panel, written as it goes:
 * on Enter, on leaving a field (Tab, a click elsewhere) and when the panel
 * closes. One write runs at a time; what is typed while one is written is
 * written after it. Typed fields hold while the instance stands where it stood
 * when they were typed: a drag, an undo or another instance shows where it
 * stands again, and what was typed for where it stood before is not written.
 */
import type { Written } from './commit';
import type { PlacementEdit } from './componentEdit';

export type Typing = { at: string; instance: string; edit: PlacementEdit };

export class PlacementDraft {
  private typing: Typing | null = null;
  /** The typed placement being written, and whether another was typed meanwhile. */
  private writing: PlacementEdit | null = null;
  private again = false;

  constructor(
    /** An instance and where it stands now (its stored placement), as one key. */
    private readonly standing: (instance: string) => string,
    private readonly write: (instance: string, edit: PlacementEdit) => Promise<Written>,
    /** Called with what is typed whenever it changes, and with whether a write runs. */
    private readonly changed: (typing: Typing | null, busy: boolean) => void,
  ) {}

  get current(): Typing | null {
    return this.typing;
  }

  type(instance: string, edit: PlacementEdit): void {
    this.set({ at: this.standing(instance), instance, edit });
  }

  /** Writes what is typed, if it is typed for where the instance stands. Resolves once nothing is left to write. */
  async place(): Promise<void> {
    const now = this.typing;
    if (!now || now.at !== this.standing(now.instance)) return;
    if (this.writing) {
      if (this.writing !== now.edit) this.again = true;
      return;
    }
    const { instance, edit } = now;
    this.writing = edit;
    this.changed(this.typing, true);
    const written = await this.write(instance, edit);
    this.writing = null;
    const left = this.typing;
    // What was written shows as stored; what was typed since stays, against where the instance stands now.
    if (written.ok && left) this.typing = left.edit === edit ? null : { ...left, at: this.standing(left.instance) };
    this.changed(this.typing, false);
    if (this.again) {
      this.again = false;
      await this.place();
    }
  }

  private set(next: Typing | null): void {
    this.typing = next;
    this.changed(next, this.writing !== null);
  }
}
