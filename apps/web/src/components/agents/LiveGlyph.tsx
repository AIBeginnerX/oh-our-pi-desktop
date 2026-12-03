import { useEffect, useRef } from "react";
import { frame, squareSize } from "./liveGlyphFrames.ts";

const active = new Set<(now: number) => void>();
let timer: number | undefined;

function schedule() {
  if (document.hidden || !active.size) {
    window.clearInterval(timer);
    timer = undefined;
  } else if (timer === undefined) {
    timer = window.setInterval(() => {
      const now = performance.now();
      for (const draw of active) draw(now);
    }, 80);
  }
}

export function LiveGlyph({ letter, className }: { letter: string; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let visible = false;

    function paint(elapsed: number) {
      if (!canvas || !ctx) return;
      const size = Math.round(canvas.clientWidth * window.devicePixelRatio);
      if (!size) return;
      if (canvas.width !== size || canvas.height !== size) {
        canvas.width = size;
        canvas.height = size;
      }
      const unit = size / 14;
      const side = Math.max(1, Math.round(squareSize * unit));
      ctx.clearRect(0, 0, size, size);
      // A canvas does not inherit the element's colour: "currentColor" paints black here.
      ctx.fillStyle = getComputedStyle(canvas).color;
      for (const { x, y } of frame(letter, elapsed)) {
        ctx.fillRect(
          Math.round((7 + x) * unit - side / 2),
          Math.round((7 + y) * unit - side / 2),
          side,
          side,
        );
      }
    }

    const draw = (now: number) => paint(now - start);
    const theme = new MutationObserver(() => paint(0));
    function sync() {
      active.delete(draw);
      theme.disconnect();
      if (visible && !document.hidden) {
        if (motion.matches) {
          paint(0);
          theme.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"],
          });
        } else {
          draw(performance.now());
          active.add(draw);
        }
      }
      schedule();
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      sync();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      active.delete(draw);
      schedule();
    };
  }, [letter]);
  return <canvas ref={ref} aria-hidden="true" className={className} />;
}
