// Copies each product's Google Fonts (the stylesheet and every woff2 file it names, unchanged) into public/fonts, with each family's licence.
// The faces are SIL Open Font License 1.1 (google/fonts ofl/<family>/OFL.txt): redistribution is allowed with the copyright and licence.
// Run again only to update the fonts:  npx tsx apps/web/scripts/fetch-fonts.mts
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PRODUCT_SLUGS } from '@codela/design';
import { googleFontsHref, productFamilies } from '../src/lib/fonts';

const OUT = join(import.meta.dirname, '..', 'public', 'fonts');
// Google picks the format by browser; current Chrome, Firefox and Safari all get these same woff2 files with unicode-range subsets
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const get = async (url: string) => { const r = await fetch(url, { headers: { 'user-agent': UA } }); if (!r.ok) throw new Error(`${r.status} ${url}`); return r; };

for (const slug of PRODUCT_SLUGS) {
  let css = await (await get(googleFontsHref(slug))).text();
  for (const url of new Set(css.match(/https:\/\/fonts\.gstatic\.com\/s\/[^)]+\.woff2/g) ?? [])) {
    const local = `/fonts/files/${url.slice('https://fonts.gstatic.com/s/'.length)}`; const file = join(OUT, '..', local);
    if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.from(await (await get(url)).arrayBuffer())); }
    css = css.split(url).join(local);
  }
  for (const fam of productFamilies(slug)) {
    const id = fam.replace(/ /g, '').toLowerCase(); const lic = join(OUT, 'files', id, 'OFL.txt');
    if (!existsSync(lic)) { mkdirSync(dirname(lic), { recursive: true }); writeFileSync(lic, await (await get(`https://raw.githubusercontent.com/google/fonts/main/ofl/${id}/OFL.txt`)).text()); }
  }
  writeFileSync(join(OUT, `${slug}.css`), `/* ${productFamilies(slug).join(' + ')}: copied unchanged from ${googleFontsHref(slug)} by scripts/fetch-fonts.mts. SIL Open Font License 1.1, see files/<family>/OFL.txt */\n${css}`);
  console.log(slug, 'ok');
}
