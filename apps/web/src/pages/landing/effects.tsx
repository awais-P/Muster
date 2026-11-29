import { useEffect, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router';

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Adds `in-view` once the element scrolls into view (one shared observer per element, disconnected after). */
export function useInView<T extends Element>(rootMargin = '0px 0px -12% 0px') {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setInView(true); io.disconnect(); } }, { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);
  return [ref, inView] as const;
}

export function InView({ as: Tag = 'div', className = '', children, style, id }: { as?: ElementType; className?: string; children: ReactNode; style?: CSSProperties; id?: string }) {
  const [ref, inView] = useInView<HTMLElement>();
  return <Tag ref={ref} id={id} style={style} className={`${className} ${inView ? 'in-view' : ''}`}>{children}</Tag>;
}

/** Mono label that decodes from random glyphs when it scrolls into view. */
const GLYPHS = '!<>-_\\/[]{}=+*^?#~;:%01';
export function Scramble({ text, className = '' }: { text: string; className?: string }) {
  const [ref, inView] = useInView<HTMLSpanElement>();
  const [out, setOut] = useState(() => text.replace(/\S/g, ' '));
  useEffect(() => {
    if (!inView) return;
    if (reducedMotion()) { setOut(text); return; }
    let frame = 0, raf = 0;
    const total = 26;
    const tick = () => {
      frame++;
      const done = Math.floor((frame / total) * text.length);
      setOut([...text].map((ch, i) => (i < done || ch === ' ' ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join(''));
      if (frame < total) raf = requestAnimationFrame(tick); else setOut(text);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, text]);
  return <span ref={ref} aria-label={text} className={`f-mono text-[13px] ${className}`}><span aria-hidden>{out}</span></span>;
}

export function Roll({ children }: { children: string }) {
  return <span className="roll"><span><span>{children}</span><span aria-hidden>{children}</span></span></span>;
}

type ChipProps = { to: string; children: string; color?: string; className?: string };
export function Chip({ to, children, color, className = '' }: ChipProps) {
  const style = color ? ({ '--chip': color } as CSSProperties) : undefined;
  const inner = <><Roll>{children}</Roll><ArrowUpRight className="size-5" strokeWidth={2.4} aria-hidden /></>;
  return to.startsWith('#')
    ? <a href={to} className={`chip roll-host ${className}`} style={style}>{inner}</a>
    : <Link to={to} className={`chip roll-host ${className}`} style={style}>{inner}</Link>;
}

/** Infinite horizontal ticker. Children are rendered twice so the loop is seamless. */
export function Ticker({ children, duration = 28, className = '' }: { children: ReactNode; duration?: number; className?: string }) {
  return (
    <div className={`ticker-wrap overflow-hidden ${className}`} aria-hidden>
      <div className="ticker" style={{ '--dur': `${duration}s` } as CSSProperties}>
        <div className="flex shrink-0">{children}</div>
        <div className="flex shrink-0">{children}</div>
      </div>
    </div>
  );
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/**
 * Ordered-dither "pixel" artwork drawn from moving blobs. Pure canvas, ~24 fps,
 * paused while off-screen, a single still frame for reduced-motion users.
 */
export function DitherCanvas({ fg = '#b794ff', bg = 'transparent', cell = 6, circle = false, seed = 1, intensity = 1, className = '' }: {
  fg?: string; bg?: string; cell?: number; circle?: boolean; seed?: number; intensity?: number; className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let w = 0, h = 0, cols = 0, rows = 0, raf = 0, visible = false, last = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      w = r.width; h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / cell); rows = Math.ceil(h / cell);
    };
    const draw = (t: number) => {
      const time = t / 1000 * 0.35 + seed * 10;
      ctx.clearRect(0, 0, w, h);
      if (bg !== 'transparent') { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); }
      ctx.fillStyle = fg;
      const blobs = [0, 1, 2].map((k) => ({
        x: 0.5 + 0.32 * Math.sin(time * (0.7 + k * 0.23) + k * 2.1 + seed),
        y: 0.5 + 0.3 * Math.cos(time * (0.5 + k * 0.31) + k * 1.7),
        r: 0.22 + 0.06 * Math.sin(time + k),
      }));
      for (let y = 0; y < rows; y++) {
        const ny = (y + 0.5) / rows;
        for (let x = 0; x < cols; x++) {
          const nx = (x + 0.5) / cols;
          if (circle && (nx - 0.5) ** 2 + (ny - 0.5) ** 2 > 0.25) continue;
          let v = 0;
          for (const b of blobs) v += (b.r * b.r) / ((nx - b.x) ** 2 + (ny - b.y) ** 2 + 0.002);
          v = Math.min(1, (v / 3.2) * intensity);
          if (v > BAYER[(x & 3) + ((y & 3) << 2)]!) ctx.fillRect(x * cell, y * cell, cell - 1, cell - 1);
        }
      }
    };
    const loop = (t: number) => {
      if (!visible) return;
      if (t - last > 42) { draw(t); last = t; }
      raf = requestAnimationFrame(loop);
    };
    resize();
    draw(performance.now());
    const still = reducedMotion();
    const ro = new ResizeObserver(() => { resize(); draw(performance.now()); });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting && !still;
      cancelAnimationFrame(raf);
      if (visible) raf = requestAnimationFrame(loop);
    });
    io.observe(canvas);
    return () => { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); };
  }, [fg, bg, cell, circle, seed, intensity]);
  return <canvas ref={ref} className={`block w-full h-full ${className}`} aria-hidden />;
}

/** Tiny pixel-art clock, drawn as SVG squares (crisp at any size, ~1 KB). */
const CLOCK = [
  '....XXXXX....',
  '..XX.....XX..',
  '.X....X....X.',
  '.X....X....X.',
  'X.....X.....X',
  'X.....X.....X',
  'X.....XXXX..X',
  'X...........X',
  'X...........X',
  '.X.........X.',
  '.X.........X.',
  '..XX.....XX..',
  '....XXXXX....',
];
export function PixelClock({ className = '', color = '#b794ff' }: { className?: string; color?: string }) {
  return (
    <svg viewBox="0 0 13 13" className={className} shapeRendering="crispEdges" aria-hidden>
      {CLOCK.flatMap((row, y) => [...row].map((c, x) => (c === 'X' ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={color} /> : null)))}
    </svg>
  );
}

/** A live-looking task timer for the hero mosaic. */
export function LiveTimer() {
  const [s, setS] = useState(2 * 3600 + 41 * 60 + 17);
  useEffect(() => {
    if (reducedMotion()) return;
    const id = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const p = (n: number) => String(n).padStart(2, '0');
  return <span className="tabular-nums">{p(Math.floor(s / 3600))}:{p(Math.floor((s % 3600) / 60))}:{p(s % 60)}</span>;
}
