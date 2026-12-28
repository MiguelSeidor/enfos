/**
 * Landing page behaviour. Owner: UI.
 *
 * Deliberately tiny: this file exists so the page can reveal sections as they
 * arrive and so it can warm the game up before the player asks for it. Anything
 * heavier belongs in the game bundle, which this page never loads.
 */

/**
 * Marks the document as scripted. Every reveal rule is scoped under `.js`, so
 * a page with JavaScript blocked shows all of its content instead of a column
 * of invisible sections waiting for an observer that will never run.
 */
document.documentElement.classList.add('js');

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (reduceMotion) {
  for (const el of document.querySelectorAll('.reveal')) el.classList.add('is-in');
} else {
  // IntersectionObserver rather than a scroll listener: the browser batches it
  // off the main thread, and a scroll handler on a page with large images is
  // exactly where jank comes from.
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        // Siblings that enter together are staggered by their position in the
        // group. Short delays only: past about 80 ms per item the cascade stops
        // reading as rhythm and starts reading as lag.
        const group = el.parentElement ? [...el.parentElement.children].filter((c) => c.classList.contains('reveal')) : [el];
        const index = Math.max(0, group.indexOf(el));
        el.style.transitionDelay = `${Math.min(index, 4) * 60}ms`;
        el.classList.add('is-in');
        observer.unobserve(el);
      }
    },
    // Fires a little before the element is fully on screen, so the movement is
    // finishing as the reader's eye arrives rather than starting then.
    { rootMargin: '0px 0px -12% 0px', threshold: 0.15 },
  );

  for (const el of document.querySelectorAll('.reveal')) observer.observe(el);
}

/**
 * Brings in the hero loop, once the page has finished the work that matters.
 *
 * The still underneath is the LCP and it is already painted by the time any of
 * this runs, so the video is pure addition: it is fetched after `load`, it
 * fades in only when the browser reports it is really playing, and if anything
 * at all goes wrong the frame simply stays. That ordering is the whole reason
 * this page can have motion without paying for it — a live three.js scene here
 * would be 163 KB gzip of script that has to parse, compile and build a WebGL
 * context before it draws anything, against 0.6 KB for this entire file.
 *
 * It is skipped outright when the reader asked for less motion, on a narrow
 * screen where the loop would be cropped to a sliver of itself and the bytes
 * are likeliest to be metered, and whenever the connection says it is slow or
 * the user has asked to save data.
 */
function startHeroLoop(): void {
  const videos = [...document.querySelectorAll<HTMLVideoElement>('.hero-video')];
  const src = videos[0]?.dataset.src;
  if (videos.length < 2 || !src) return;
  if (reduceMotion) return;
  if (window.matchMedia('(max-width: 640px)').matches) return;

  const link = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (link?.saveData) return;
  if (link?.effectiveType && /(^|-)2g$/.test(link.effectiveType)) return;

  /**
   * The handover, in seconds before the end of a lap.
   *
   * Two numbers, and the gap between them is the whole point. Measured with
   * requestVideoFrameCallback, starting this clip from its first frame costs a
   * ~315 ms freeze about a third of a second in — every time, whether it got
   * there by seeking or by a fresh play. That is the stall that was reported,
   * and it is not the loop seam: the seam itself measured 83 ms.
   *
   * So the incoming copy is started well before it is needed and spends that
   * freeze INVISIBLE, and only crosses over once it is past it and running
   * clean. `PREROLL - HANDOVER` is how far into the clip the incoming copy
   * already is when it becomes the visible one, and the last shot of the
   * montage is composed to land on exactly that moment.
   */
  const PREROLL = 1.6;
  const HANDOVER = 0.6;

  let current = 0;
  const other = (): HTMLVideoElement => videos[1 - current]!;

  const watch = (v: HTMLVideoElement): void => {
    let rolled = false;
    const tick = (): void => {
      if (v !== videos[current]) return;
      const left = v.duration ? v.duration - v.currentTime : Infinity;

      // Running start, still invisible.
      if (!rolled && left <= PREROLL) {
        rolled = true;
        void other().play().catch(() => {});
      }

      if (left <= HANDOVER) {
        const next = other();
        current = 1 - current;
        next.classList.add('is-playing');
        v.classList.remove('is-playing');
        // Rewind the one that just left, once it has faded out. This is the
        // seek that used to happen on screen, and the only reason there are
        // two of these elements.
        window.setTimeout(() => {
          v.pause();
          v.currentTime = 0;
        }, 1000);
        watch(next);
        return;
      }
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  };

  for (const v of videos) v.src = src;
  const first = videos[0]!;
  first.addEventListener(
    'playing',
    () => {
      first.classList.add('is-playing');
      watch(first);
    },
    { once: true },
  );
  // Muted autoplay is allowed everywhere, but a rejected promise here is not an
  // error worth surfacing: the still is already a complete hero section.
  void first.play().catch(() => {});
}

if (document.readyState === 'complete') startHeroLoop();
else window.addEventListener('load', startHeroLoop, { once: true });

/**
 * Starts fetching the game the moment the player shows intent, so the click on
 * "Jugar" lands on a page that is already on its way. Pointer-down rather than
 * click: on a phone that is a couple of hundred milliseconds of head start.
 */
let warmed = false;
const warm = (): void => {
  if (warmed) return;
  warmed = true;
  const link = document.createElement('link');
  link.rel = 'prefetch';
  link.as = 'document';
  link.href = '/play/';
  document.head.appendChild(link);
};

for (const cta of document.querySelectorAll('a[href="/play/"]')) {
  cta.addEventListener('pointerenter', warm, { once: true });
  cta.addEventListener('pointerdown', warm, { once: true });
}
