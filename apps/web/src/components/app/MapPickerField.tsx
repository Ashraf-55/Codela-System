'use client';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { useI18n } from '../Providers';

export const osmLink = (lat: number, lng: number) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
export const osmEmbed = (lat: number, lng: number) => { const d = 0.004; return `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d}%2C${lng + d}%2C${lat + d}&layer=mapnik&marker=${lat}%2C${lng}`; };

/** One click on the map = one place. Replaces the four separate map fields (lat, lng, map link, embed link): the app fills all four from the point. */
export function MapPickerField({ lat, lng, onPick }: { lat: string; lng: string; onPick: (lat: number, lng: number) => void }) {
  const { locale } = useI18n(); const ar = locale === 'ar'; const el = useRef<HTMLDivElement>(null); const pick = useRef(onPick); pick.current = onPick;
  useEffect(() => {
    if (!el.current) return; let map: import('leaflet').Map | undefined; let dead = false;
    void import('leaflet').then((L) => {
      if (dead || !el.current) return; const a = Number(lat), b = Number(lng); const has = lat !== '' && lng !== '' && Number.isFinite(a) && Number.isFinite(b);
      map = L.map(el.current, { scrollWheelZoom: false }).setView(has ? [a, b] : [26.8, 30.8], has ? 15 : 5);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
      const icon = L.divIcon({ className: 'est-pin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 22] });
      let marker = has ? L.marker([a, b], { icon, keyboard: false }).addTo(map) : undefined;
      map.on('click', (ev: import('leaflet').LeafletMouseEvent) => { const la = Math.round(ev.latlng.lat * 1e6) / 1e6, ln = Math.round(ev.latlng.lng * 1e6) / 1e6; if (marker) marker.setLatLng([la, ln]); else marker = L.marker([la, ln], { icon, keyboard: false }).addTo(map!); pick.current(la, ln); });
    });
    return () => { dead = true; map?.remove(); };
    // the map is created once; later lat/lng changes come from this very map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const has = lat !== '' && lng !== '';
  return (
    <div className="stack" style={{ gridColumn: '1 / -1', gap: 6 }}>
      <b>{ar ? 'الموقع على الخريطة' : 'Location on the map'}</b>
      <div ref={el} role="application" aria-label={ar ? 'اضغط على الخريطة لتحديد الموقع' : 'Click the map to set the location'} data-testid="map-picker" style={{ isolation: 'isolate', height: 260, borderRadius: 12, overflow: 'hidden', border: '1px solid var(--border)' }} />
      <span className="hint">{has ? `${lat}, ${lng}` : ar ? 'اضغط على الخريطة لتحديد المكان (اختياري)' : 'Click the map to place the pin (optional)'}</span>
    </div>
  );
}
