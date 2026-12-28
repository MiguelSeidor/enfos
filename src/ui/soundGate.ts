/**
 * "Click to enable sound" chip. Owner: UI.
 *
 * Every browser refuses to start an `AudioContext` until the page has had a
 * real user gesture, and this game has no loading button to spend that gesture
 * on: it boots straight into the title screen. So a player who reads the
 * screen and moves the mouse without pressing anything sits in silence and
 * concludes the game has no sound — which is what the first playtest of this
 * build reported.
 *
 * The audio module already unlocks on the first `pointerdown` or `keydown`
 * anywhere in the window. This only makes the wait visible, and gives the
 * gesture something obvious to land on.
 */

export interface SoundGateOptions {
  /** The audio context's state, or null while there is no graph yet. */
  state: () => string | null;
}

export class SoundGate {
  readonly root: HTMLElement;
  private timer = 0;

  constructor(private readonly opts: SoundGateOptions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sound-gate is-hidden';
    const icon = document.createElement('span');
    icon.className = 'sound-gate-icon';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = 'Haz clic para activar el sonido';
    button.append(icon, label);
    // The click itself is the gesture the browser is waiting for: the audio
    // module listens in the capture phase, so it has already resumed the
    // context by the time this handler runs and the chip can go at once.
    button.addEventListener('click', () => this.poll());
    this.root = button;
  }

  /** Starts watching. Cheap enough to leave running: twice a second. */
  start(): void {
    this.poll();
    this.timer = window.setInterval(() => this.poll(), 500);
  }

  dispose(): void {
    window.clearInterval(this.timer);
  }

  private poll(): void {
    // No graph yet is the locked case, not an error: the graph is built by the
    // same gesture that unlocks it.
    const locked = this.opts.state() !== 'running';
    this.root.classList.toggle('is-hidden', !locked);
  }
}
