import { LOGO_PATHS } from '@/lib/logo';

/** PyLearn logo in the current text colour. Always shown next to the name, so it is hidden from screen readers. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      {LOGO_PATHS.map(d => <path key={d} d={d} />)}
    </svg>
  );
}
