interface DeveloperWatermarkProps {
  className?: string;
  href?: string;
}

export function DeveloperWatermark({
  className = '',
  href = 'https://www.instagram.com/kaif_syed_official',
}: DeveloperWatermarkProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Website designed and developed by Syed Kaif Mustafa (opens Instagram profile in new tab)"
      title="Syed Kaif Mustafa (@kaif_syed_official)"
      className={`group inline-flex flex-col items-center justify-center gap-0.5 text-center select-none cursor-pointer transition-all duration-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--gm-accent-primary)] rounded-md ${className}`}
    >
      <div className="flex items-center justify-center gap-2">
        <span
          className="w-1 h-1 rounded-full bg-[var(--gm-accent-primary)] opacity-75 shadow-[0_0_6px_var(--gm-accent-glow)] shrink-0 transition-transform duration-200 group-hover:scale-125 group-hover:opacity-100"
          aria-hidden="true"
        />
        <span className="text-[11px] font-semibold tracking-[0.24em] uppercase text-[var(--gm-text-secondary)] transition-colors duration-200 group-hover:text-[var(--gm-accent-primary)]">
          SYED KAIF MUSTAFA
        </span>
        <span
          className="w-1 h-1 rounded-full bg-[var(--gm-accent-primary)] opacity-75 shadow-[0_0_6px_var(--gm-accent-glow)] shrink-0 transition-transform duration-200 group-hover:scale-125 group-hover:opacity-100"
          aria-hidden="true"
        />
      </div>
      <span className="text-[8.5px] font-medium tracking-[0.28em] uppercase text-[var(--gm-text-muted)] transition-colors duration-200 group-hover:text-[var(--gm-text-secondary)]">
        WEBSITE DESIGN <span className="text-[var(--gm-accent-primary)] font-semibold">&amp;</span> DEVELOPMENT
      </span>
    </a>
  );
}
