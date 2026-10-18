interface DeveloperWatermarkProps {
  className?: string;
}

export function DeveloperWatermark({ className = '' }: DeveloperWatermarkProps) {
  return (
    <div
      className={`inline-flex flex-col items-center justify-center gap-0.5 text-center select-none ${className}`}
      aria-label="Website designed and developed by Syed Kaif Mustafa"
    >
      <div className="flex items-center justify-center gap-2">
        <span
          className="w-1 h-1 rounded-full bg-[var(--gm-accent-primary)] opacity-75 shadow-[0_0_6px_var(--gm-accent-glow)] shrink-0"
          aria-hidden="true"
        />
        <span className="text-[11px] font-semibold tracking-[0.24em] uppercase text-[var(--gm-text-secondary)]">
          SYED KAIF MUSTAFA
        </span>
        <span
          className="w-1 h-1 rounded-full bg-[var(--gm-accent-primary)] opacity-75 shadow-[0_0_6px_var(--gm-accent-glow)] shrink-0"
          aria-hidden="true"
        />
      </div>
      <span className="text-[8.5px] font-medium tracking-[0.28em] uppercase text-[var(--gm-text-muted)]">
        WEBSITE DESIGN <span className="text-[var(--gm-accent-primary)] font-semibold">&amp;</span> DEVELOPMENT
      </span>
    </div>
  );
}
