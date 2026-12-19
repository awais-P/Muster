import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cx } from './ui';

/** Small dropdown: closes on outside click, Escape and item selection. No library needed. */
export function Menu({ trigger, children, align = 'left', className }: {
  trigger: (props: { open: boolean; toggle: () => void; id: string }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o), id })}
      {open && (
        <div id={id} role="menu" className={cx(
          'absolute z-50 mt-1.5 min-w-56 rounded-xl bg-surface-2 border border-border-strong p-1.5 shadow-2xl shadow-black/60',
          align === 'right' ? 'right-0' : 'left-0', className,
        )}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onSelect, children, active, danger }: { onSelect: () => void; children: ReactNode; active?: boolean; danger?: boolean }) {
  return (
    <button role="menuitem" onClick={onSelect} className={cx(
      'w-full flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-left text-[13.5px] cursor-pointer',
      danger ? 'text-danger hover:bg-danger-soft' : 'text-text hover:bg-surface-3',
      active && 'bg-accent-soft',
    )}>{children}</button>
  );
}

/** Modal dialog on top of the native <dialog> element: focus trapping and Escape come for free. */
export function Dialog({ open, onClose, title, description, children, width = 460 }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; width?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d || !open) return;
    const back = document.activeElement as HTMLElement | null;
    return () => { if (d.open) d.close(); if (back?.isConnected) back.focus(); };
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // showModal() focuses the first button (the close icon); put the cursor in the first field instead.
      (d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>('input:not([readonly]), select, textarea'))?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    // A "close" event that arrives after the dialog was shown again (StrictMode's mount → unmount → mount) is stale.
    <dialog ref={ref} onClose={() => { if (!ref.current?.open) onClose(); }} aria-labelledby={titleId}
      onMouseDown={(e) => { downOnBackdrop.current = e.target === ref.current; }}
      onClick={(e) => { if (e.target === ref.current && downOnBackdrop.current) onClose(); }}
      className="m-auto rounded-2xl bg-surface-2 border border-border-strong text-text p-0 shadow-2xl shadow-black/70 backdrop:bg-black/70 backdrop:backdrop-blur-[2px] max-w-[calc(100vw-32px)]"
      style={{ width }}>
      {open && (
        <div className="p-6">
          <div className="flex items-start justify-between gap-4 mb-5">
            <div>
              <h2 id={titleId} className="text-[17px] font-semibold">{title}</h2>
              {description && <p className="text-[13px] text-muted mt-1">{description}</p>}
            </div>
            <button onClick={onClose} aria-label="Close" className="text-faint hover:text-text p-1 -m-1 rounded-md cursor-pointer"><X className="size-4.5" /></button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
