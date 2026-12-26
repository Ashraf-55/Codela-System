/** Pages allowed inside a map frame. proxy.ts puts the same list in the Content-Security-Policy, so a link accepted here is never blocked there. */
export const MAP_FRAMES = ['https://www.google.com/maps/', 'https://maps.google.com/maps', 'https://www.openstreetmap.org/export/embed.html'];
// Google's own "embed a map" link; the link the API builds from a property's point; the link the map picker builds (OpenStreetMap)
const EMBED = /^https:\/\/(?:www\.google\.com\/maps\/embed\?|maps\.google\.com\/maps\?(?=\S*[?&]output=embed(?:&|$))|www\.openstreetmap\.org\/export\/embed\.html\?)[^\s"'<>]+$/;
export const safeEmbed = (u?: string) => (u && EMBED.test(u) ? u : undefined);
