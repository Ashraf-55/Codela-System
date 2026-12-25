import { ICONS } from '@codela/design';

/** One icon from the internal SVG library (no network, no font). Decorative by default: pass `label` to make it meaningful. */
export function Icon({ name, size = 24, label, className = 'ic' }: { name?: string; size?: number; label?: string; className?: string }) {
  const def = (name && ICONS[name]) || ICONS.star;
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false" dangerouslySetInnerHTML={{ __html: def.body }} />;
}
