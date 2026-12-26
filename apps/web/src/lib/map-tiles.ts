import type * as Leaflet from 'leaflet';

/**
 * The street map under every Leaflet map (one place only). OpenStreetMap answers "403 Access blocked" to requests that do not say which site they
 * come from, and a proxy or a browser setting can remove that from the whole page: the tiles therefore ask for it themselves (origin only, never the path).
 * These are volunteer servers for normal use; with many visitors change the address here to a paid map service (proxy.ts allows any https image).
 */
export const streetTiles = (L: typeof Leaflet) => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors', referrerPolicy: 'strict-origin-when-cross-origin' });
