import { useEffect, useState, type CSSProperties } from 'react';
import { ArrowUpRight, Pause } from 'lucide-react';
import { Link } from 'react-router';
import { useSession } from '../../lib/queries';
import '../../styles/marketing.css';
import { Chip, DitherCanvas, InView, LiveTimer, PixelClock, Roll, Scramble, Ticker } from './effects';

const NAV = [
  { href: '#workflow', label: 'WORKFLOW' },
  { href: '#product', label: 'PRODUCT' },
  { href: '#teams', label: 'TEAMS' },
];

export default function LandingPage() {
  useEffect(() => {
    const html = document.documentElement;
    html.style.scrollBehavior = 'smooth';
    document.title = 'Muster — your team, accounted for';
    return () => { html.style.scrollBehavior = ''; document.title = 'Muster'; };
  }, []);

  return (
    <div className="mk min-h-full overflow-x-clip">
      <Header />
      <Hero />
      <Workflow />
      <ProductBand />
      <Statement />
      <Audiences />
      <Footer />
    </div>
  );
}

/* ───────────────────────── Header ───────────────────────── */

function Header() {
  const { data: session } = useSession();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return (
    <header className={`fixed inset-x-0 top-0 z-50 h-16 px-4 lg:px-[30px] flex items-center gap-2 transition-colors duration-300 ${scrolled ? 'bg-[#0b0a10]/80 backdrop-blur-md border-b border-white/[0.06]' : ''}`}>
      <Link to="/" className="roll-host relative px-4 py-1.5 rounded-[50%] shadow-[inset_0_0_0_1.4px_var(--mk-lilac)] f-ui font-semibold text-[17px] tracking-tight" aria-label="Muster home">
        <Roll>MUSTER</Roll>
      </Link>
      <nav className="hidden md:flex items-center ml-auto" aria-label="Sections">
        {NAV.map((n) => <a key={n.href} href={n.href} className="nav-link roll-host"><Roll>{n.label}</Roll></a>)}
        <span className="w-px h-4 bg-white/20 mx-3" />
      </nav>
      <div className="ml-auto md:ml-0 flex items-center gap-2">
        {session ? (
          <Chip to="/app" color="var(--mk-lime)" className="!h-9 !text-[16px]">OPEN MUSTER</Chip>
        ) : (
          <>
            <Link to="/login" className="nav-link roll-host"><Roll>LOG IN</Roll></Link>
            <Chip to="/signup" color="var(--mk-lime)" className="!h-9 !text-[16px]">SIGN UP</Chip>
          </>
        )}
      </div>
    </header>
  );
}

/* ───────────────────────── Hero ───────────────────────── */

const words = (text: string, start = 0) =>
  text.split(' ').map((w, i) => <span key={i} className="rise" style={{ '--i': start + i } as CSSProperties}>{w}&nbsp;</span>);

function Hero() {
  return (
    <section className="lg:grid lg:grid-cols-[40%_60%]">
      {/* Mosaic: sticks while the right column scrolls past */}
      <div className="h-[64svh] lg:h-svh lg:sticky lg:top-0 grid grid-cols-2 grid-rows-[44%_56%]">
        <TimerTile />
        <div className="relative bg-[#7c4dee] overflow-hidden">
          <DitherCanvas fg="#efe6ff" cell={8} seed={3} intensity={1.15} />
          <span className="absolute left-3 bottom-3 f-mono text-[11px] text-white/90 bg-black/40 px-1.5">roll_call · 09:00</span>
          <span className="absolute right-3 top-3 f-mono text-[11px] text-white/90 bg-black/40 px-1.5">12 / 14 here</span>
        </div>
        <PipelineTile />
      </div>

      <div className="flex flex-col lg:min-h-svh pt-10 lg:pt-36">
        <div className="px-5 lg:px-[30px]">
          <span className="sel-tag f-ui text-[20px] lg:text-[24px] font-medium tracking-[-0.04em] rise" style={{ '--i': 0 } as CSSProperties}>
            TEAM WORKSPACE<i style={{ left: -4 }} /><i style={{ right: -4 }} />
          </span>
          <h1 className="f-display leading-[0.95] text-[clamp(64px,9vw,128px)] mt-5">{words('Muster', 1)}</h1>
          <p className="f-display text-[clamp(26px,3.2vw,44px)] leading-[1.18] mt-4 max-w-[22ch] text-[var(--mk-ink)]">
            {words('Your team, accounted for.', 2)}
          </p>
          <p className="f-display text-[clamp(20px,2vw,26px)] leading-snug mt-4 max-w-[30ch] text-[var(--mk-dim)]">
            {words('See who is here, what they are working on, and for how long.', 6)}
          </p>
          <div className="mt-9 rise" style={{ '--i': 16 } as CSSProperties}>
            <div className="flex flex-wrap gap-3">
              <Chip to="/signup" color="var(--mk-lime)">GET STARTED</Chip>
              <Chip to="/login" color="var(--mk-pink)">LOG IN</Chip>
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-16" />

        <Ticker className="bg-[var(--mk-lime)] text-[#111] py-2" duration={26}>
          {['Now in early access', 'Task pipelines', 'One-tap timers', 'Rooms and roll call', 'Supervisor live board', 'Fair performance insights'].map((t) => (
            <span key={t} className="f-ui font-semibold text-[18px] tracking-[-0.02em] px-6 whitespace-nowrap">{t} <span className="pl-6">✳</span></span>
          ))}
        </Ticker>

        <div className="px-5 lg:px-[30px] py-10 lg:py-14">
          <div className="border-t border-b border-[var(--mk-line)] py-6">
            <Scramble text="Built for" className="text-[var(--mk-dim)]" />
            <Ticker className="mt-5" duration={34}>
              {['Software houses', 'QA teams', 'Design studios', 'Agencies', 'Remote teams', 'Support desks'].map((t) => (
                <span key={t} className="f-ui font-medium text-[30px] lg:text-[36px] tracking-[-0.04em] text-white/55 px-8 whitespace-nowrap">
                  {t}<span className="text-[var(--mk-violet)] pl-16">✦</span>
                </span>
              ))}
            </Ticker>
          </div>
        </div>
      </div>
    </section>
  );
}

function TimerTile() {
  return (
    <div className="relative bg-[#100d17] overflow-hidden p-4 pt-16 flex flex-col">
      <div className="absolute inset-0 opacity-[0.07] bg-[repeating-linear-gradient(0deg,#fff_0_1px,transparent_1px_3px)]" />
      <span className="relative f-mono text-[11px] text-white/60">ERP-42 · Revise Deal</span>
      <div className="relative mt-auto">
        <div className="flex items-center gap-2 f-mono text-[11px] text-[var(--mk-lime)]">
          <span className="size-2 bg-[var(--mk-lime)] blink" /> WORKING · QA TESTING
        </div>
        <div className="f-ui font-bold text-[clamp(26px,3.4vw,46px)] tracking-[-0.04em] leading-none mt-2"><LiveTimer /></div>
      </div>
      <div className="relative mt-3 flex items-center justify-between">
        <span className="f-mono text-[11px] text-white/50">Dana · started 09:02</span>
        <span className="size-8 grid place-items-center bg-[var(--mk-lilac)] text-black"><Pause className="size-4" fill="currentColor" /></span>
      </div>
    </div>
  );
}

function PipelineTile() {
  const cols = ['DEV', 'QA ×2', 'FINAL'];
  return (
    <div className="col-span-2 relative overflow-hidden bg-[radial-gradient(120%_90%_at_30%_100%,#2a1a55_0%,#120c22_45%,#07060b_100%)] p-4 lg:p-6">
      <div className="absolute inset-0 dots text-[var(--mk-lime)] opacity-[0.12] [mask-image:radial-gradient(70%_70%_at_70%_30%,#000,transparent)]" />
      <div className="relative grid grid-cols-3 gap-[10px] h-full">
        {cols.map((c) => (
          <div key={c} className="border-t border-white/25 pt-2">
            <span className="f-mono text-[11px] text-white/70">{c}</span>
          </div>
        ))}
      </div>
      {/* Cards hopping across the stages */}
      <div className="absolute left-4 lg:left-6 right-4 lg:right-6 top-12 lg:top-14 grid grid-cols-3 gap-[10px]">
        {[0, 3, 6].map((d, i) => (
          <div key={i} className="hop bg-white/[0.07] backdrop-blur-sm border border-white/15 p-2.5 mb-[10px] col-start-1"
            style={{ '--d': `-${d}s`, gridRow: i + 1 } as CSSProperties}>
            <div className="h-1.5 w-3/4 bg-white/60" />
            <div className="h-1.5 w-1/2 bg-white/25 mt-1.5" />
            <div className="mt-2.5 flex items-center gap-1.5">
              <span className="size-3.5 rounded-full bg-[var(--mk-lilac)]" />
              <span className="f-mono text-[10px] text-white/60">{['ERP-41', 'ERP-42', 'ERP-44'][i]}</span>
            </div>
          </div>
        ))}
      </div>
      {/* Selection frames, like a design tool */}
      <div className="absolute right-[14%] bottom-[16%] w-[26%] h-[30%] border border-white/70">
        <span className="absolute -bottom-5 right-0 f-mono text-[10px] text-white/70">send_back · 0.1284</span>
      </div>
      <div className="absolute right-[8%] bottom-[6%] size-10 border border-white/70" />
    </div>
  );
}

/* ───────────────────────── Sections ───────────────────────── */

function Wipe({ lines, color }: { lines: string[]; color?: string }) {
  return (
    <>
      {lines.map((l, i) => (
        <span key={l} className="block"><span className="wipe" style={{ '--i': i, '--wipe': color } as CSSProperties}><span>{l}</span></span></span>
      ))}
    </>
  );
}

function Workflow() {
  const points = [
    ['01', 'Pipelines that enforce the process', 'Dev, delivery, two testers, bug fixes, final sign-off — as stages with rules, not columns you type into.'],
    ['02', 'Timers on the server clock', 'One tap to start or pause the task you are on. One running timer per person, corrections only with approval.'],
    ['03', 'Roll call for every room', 'Who joined the stand-up, when, and when they left — recorded as it happens, visible to supervisors live.'],
  ];
  return (
    <InView as="section" id="workflow" className="scroll-mt-16 px-5 lg:px-[30px] pt-24 pb-20 lg:pt-[160px] lg:pb-[120px]">
      <Scramble text="The problem" className="text-[var(--mk-dim)]" />
      <h2 className="f-display text-[clamp(38px,5.2vw,72px)] leading-[1.06] mt-5"><Wipe lines={['Your tracker sheet', 'had a good run.']} /></h2>
      <p className="fade-up max-w-[52ch] text-[17px] leading-relaxed text-[var(--mk-dim)] mt-8" style={{ '--i': 2 } as CSSProperties}>
        Statuses typed by hand, no idea how long anything took, and no live view of who is working on what.
        Muster keeps the shape your team already knows and adds everything a spreadsheet never could.
      </p>
      <div className="grid md:grid-cols-3 gap-px bg-[var(--mk-line)] border-y border-[var(--mk-line)] mt-14">
        {points.map(([n, t, d], i) => (
          <div key={n} className="fade-up bg-[var(--mk-bg)] py-8 md:px-7 first:md:pl-0" style={{ '--i': i + 3 } as CSSProperties}>
            <span className="f-mono text-[13px] text-[var(--mk-lilac)]">{n}</span>
            <h3 className="f-ui font-bold text-[22px] tracking-[-0.03em] mt-3">{t}</h3>
            <p className="text-[15px] leading-relaxed text-[var(--mk-dim)] mt-2">{d}</p>
          </div>
        ))}
      </div>
    </InView>
  );
}

function ProductBand() {
  return (
    <InView as="section" id="product" className="scroll-mt-16 relative overflow-hidden bg-[#050407] py-24 lg:py-28">
      {/* Background: a dim wall of UI panels */}
      <div className="absolute inset-0 grid grid-cols-3 md:grid-cols-6 grid-rows-3 gap-[3px] opacity-60" aria-hidden>
        {Array.from({ length: 18 }, (_, i) => (
          <div key={i} className="relative bg-[#0f0d15] overflow-hidden">
            <div className="absolute inset-x-[14%] top-[22%] h-[6%] bg-white/[0.05]" />
            <div className="absolute inset-x-[14%] top-[36%] right-[40%] h-[6%] bg-white/[0.035]" />
            {i % 4 === 1 && <div className="absolute inset-0 dots text-[var(--mk-violet)] opacity-20" />}
            {i % 5 === 2 && <div className="absolute left-[14%] bottom-[18%] size-[18%] rounded-full bg-[var(--mk-lilac)]/10" />}
          </div>
        ))}
      </div>
      <div className="absolute inset-0 bg-[radial-gradient(60%_55%_at_50%_50%,rgba(5,4,7,.92),rgba(5,4,7,.55))]" aria-hidden />

      <Portal side="left" label="TASKS & TIMERS" pill="var(--mk-lilac)" seed={5} />
      <Portal side="right" label="ROOMS & ROLL CALL" pill="var(--mk-lime)" seed={9} />

      <div className="relative text-center px-5">
        <h2 className="f-display uppercase text-[clamp(44px,7vw,104px)] leading-[0.98] tracking-[-0.02em]">
          <Wipe lines={['One place', 'for the', 'whole team']} color="var(--mk-violet)" />
        </h2>
        <p className="fade-up mt-6 text-[16px] text-white/75 max-w-[38ch] mx-auto" style={{ '--i': 3 } as CSSProperties}>
          Tasks, timers, rooms, roll call and a live board for supervisors — in one fast, simple app.
        </p>
        <PixelClock className="float w-16 h-16 mx-auto mt-8" color="#a78bfa" />
        <Link to="/signup" className="fade-up roll-host inline-flex items-center gap-3 mt-8 bg-white text-black h-12 px-6 f-ui font-bold text-[17px] tracking-[-0.01em] hover:bg-[var(--mk-lime)] transition-colors" style={{ '--i': 5 } as CSSProperties}>
          <Roll>CREATE A WORKSPACE</Roll><ArrowUpRight className="size-5" strokeWidth={2.4} />
        </Link>
      </div>
    </InView>
  );
}

function Portal({ side, label, pill, seed }: { side: 'left' | 'right'; label: string; pill: string; seed: number }) {
  return (
    <div className={`hidden lg:block absolute top-1/2 -translate-y-1/2 ${side === 'left' ? 'left-[3%]' : 'right-[3%]'} size-[min(24vw,300px)] fade-up`} style={{ '--i': 2 } as CSSProperties}>
      <div className="size-full rounded-full overflow-hidden bg-[#16131f]">
        <DitherCanvas fg="#cfc6e6" cell={5} circle seed={seed} intensity={0.9} />
      </div>
      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[50%] px-6 py-2 f-display text-[clamp(16px,1.6vw,22px)] text-black shadow-[inset_0_0_0_1.5px_#000]" style={{ background: pill }}>
        {label}
      </span>
    </div>
  );
}

function Statement() {
  return (
    <InView as="section" className="relative px-5 lg:px-10 pt-24 pb-20 lg:pt-40 lg:pb-[110px]">
      <Scramble text="Muster" className="text-[var(--mk-dim)]" />
      <h2 className="f-display text-[clamp(38px,5.6vw,80px)] leading-[1.08] mt-5 max-w-[16ch]">
        <Wipe lines={['We count what', 'your team ships,', 'not just hours.']} />
      </h2>
      <div className="fade-up hidden md:block absolute right-[5%] top-[38%] w-[8%] h-[32%] bg-[var(--mk-lilac)]" style={{ '--i': 4 } as CSSProperties} aria-hidden />
      <p className="fade-up max-w-[50ch] text-[17px] leading-relaxed text-[var(--mk-dim)] mt-8" style={{ '--i': 3 } as CSSProperties}>
        Performance in Muster is built on output and quality — work passed first time, confirmed bugs, deadlines met.
        Tracked time is context, never the score. No screenshots, no keystroke logging, and everyone sees their own numbers.
      </p>
    </InView>
  );
}

function Audiences() {
  return (
    <section id="teams" className="scroll-mt-16 flex flex-col lg:flex-row items-stretch border-t border-[var(--mk-line)]">
      <InView className="relative flex-1 overflow-hidden bg-[#13111b] px-5 lg:px-10 py-10 min-h-[420px] flex flex-col">
        <div className="absolute -left-[10%] top-[18%] w-[80%] aspect-[4/3] rounded-[50%] dots text-[var(--mk-lilac)] opacity-25 rotate-[-18deg]" aria-hidden />
        <div className="relative border-t border-white/40 pt-6">
          <h2 className="f-display font-medium text-[clamp(44px,5vw,64px)] leading-[1.2] tracking-[-0.02em]">Supervisors</h2>
          <Chip to="/signup" color="var(--mk-lilac)" className="mt-3">See the live board</Chip>
        </div>
        <p className="fade-up relative mt-auto pt-16 max-w-[42ch] text-[17px] leading-relaxed text-white/80 border-b border-white/40 pb-6">
          Assign work to the right stage, watch every task move, and see who is in today — without asking around.
        </p>
      </InView>
      <InView className="group relative flex-1 overflow-hidden bg-[var(--mk-lime)] text-black px-5 lg:px-10 py-10 min-h-[420px] flex flex-col">
        <div className="absolute right-[-12%] top-[10%] w-[85%] aspect-square rounded-[50%] bg-[#b9e62e]/60" aria-hidden />
        <div className="absolute right-[-6%] top-[22%] w-[70%] aspect-square rounded-[50%] dots text-[#5c7a00] opacity-30" aria-hidden />
        <ArrowUpRight className="absolute right-8 top-14 size-20 transition-transform duration-500 [transition-timing-function:var(--mk-ease)] group-hover:rotate-45" strokeWidth={2.6} aria-hidden />
        <div className="relative border-t border-black/80 pt-6">
          <h2 className="f-display font-medium text-[clamp(44px,5vw,64px)] leading-[1.2] tracking-[-0.02em]">Members</h2>
          <Chip to="/signup" color="var(--mk-lime)" className="mt-3">Start a timer</Chip>
        </div>
        <p className="fade-up relative mt-auto pt-16 max-w-[42ch] text-[17px] leading-relaxed text-black/80 border-b border-black/80 pb-6">
          One tap to start, pause and pass your stage. Everything Muster records about you is visible to you.
        </p>
      </InView>
    </section>
  );
}

function Footer() {
  const sep = <span className="text-white/30 px-2">|</span>;
  return (
    <footer className="bg-[#08070c] border-t border-[var(--mk-line)] text-white">
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 lg:divide-x divide-[var(--mk-line)]">
        <div className="p-6 lg:p-8">
          <p className="f-ui font-bold text-[22px] leading-tight tracking-[-0.03em]">MUSTER</p>
          <p className="f-ui font-bold text-[13px] mt-4 leading-snug text-white/80">YOUR TEAM,<br />ACCOUNTED FOR.</p>
        </div>
        <div className="p-6 lg:p-8 text-[14px] leading-relaxed text-white/75">
          Early access, 2026.<br />Built in Pakistan for teams everywhere.
        </div>
        <div className="p-6 lg:p-8 text-[14px] leading-loose">
          <a href="#workflow" className="hover:text-[var(--mk-lime)]">WORKFLOW</a>{sep}
          <a href="#product" className="hover:text-[var(--mk-lime)]">PRODUCT</a>{sep}
          <a href="#teams" className="hover:text-[var(--mk-lime)]">TEAMS</a>
          <br />
          <Link to="/login" className="hover:text-[var(--mk-lime)]">LOG IN</Link>{sep}
          <Link to="/signup" className="hover:text-[var(--mk-lime)]">SIGN UP</Link>
        </div>
        <div className="p-6 lg:p-8 text-[13px] text-white/55 leading-relaxed">
          COPYRIGHT © 2026 MUSTER.<br />ALL RIGHTS RESERVED.
        </div>
      </div>
    </footer>
  );
}
