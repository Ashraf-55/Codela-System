import { describe, expect, it } from 'vitest';
import { osmEmbed } from '../src/components/app/MapPickerField';
import { MAP_FRAMES, safeEmbed } from '../src/lib/map-embed';

describe('map frames on business sites', () => {
  const ok = ['https://www.google.com/maps/embed?pb=abc', 'https://maps.google.com/maps?q=30.0444,31.2357&z=15&output=embed' /* realestate.ts */, osmEmbed(30.0444, 31.2357)];
  it('shows every link the system itself makes, and the page policy allows each one', () => {
    for (const u of ok) { expect(safeEmbed(u), u).toBe(u); expect(MAP_FRAMES.some((f) => u.startsWith(f)), u).toBe(true); }
  });
  it('refuses anything else', () => {
    for (const u of [undefined, '', 'javascript:alert(1)', 'http://www.google.com/maps/embed?pb=a', 'https://maps.google.com/maps?q=1,2', 'https://maps.google.com.evil.test/maps?output=embed', 'https://evil.test/?u=https://www.google.com/maps/embed?pb=a', 'https://www.google.com/maps/embed?pb="><script>']) expect(safeEmbed(u), String(u)).toBeUndefined();
  });
});
