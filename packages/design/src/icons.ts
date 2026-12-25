// Internal SVG icon set (plan 5.2 / 15): 24x24, stroke-based, drawn here so no icon ever loads from the internet.
// `body` is the inner markup of the <svg>; the component adds viewBox, stroke and size. Keys are what the owner picks in the gallery.
export interface IconDef { ar: string; en: string; group: 'general' | 'medical' | 'estate' | 'store' | 'food' | 'auto' | 'learn' | 'build' | 'service' | 'shipping' | 'business'; body: string }
const p = (d: string) => `<path d="${d}"/>`;
const c = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
const r = (x: number, y: number, w: number, h: number, rx = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;

export const ICONS: Record<string, IconDef> = {
  // general
  bell: { ar: 'تنبيه', en: 'Bell', group: 'general', body: p('M6 16V11a6 6 0 0112 0v5l1.5 2h-15z') + p('M10 21h4') },
  grid: { ar: 'لوحة', en: 'Dashboard', group: 'general', body: r(4, 4, 7, 9) + r(13, 4, 7, 5) + r(13, 11, 7, 9) + r(4, 15, 7, 5) },
  columns: { ar: 'مراحل', en: 'Stages', group: 'general', body: r(3.5, 4, 5, 16, 1.5) + r(9.8, 4, 5, 11, 1.5) + r(16, 4, 5, 7, 1.5) },
  file: { ar: 'مستند', en: 'Document', group: 'general', body: p('M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h5') },
  receipt: { ar: 'فاتورة', en: 'Invoice', group: 'general', body: p('M5 3l2.3 1.5L9.7 3 12 4.5 14.3 3l2.4 1.5L19 3v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21zM9 9h6M9 13h6') },
  card: { ar: 'بطاقة', en: 'Card', group: 'general', body: r(3, 5.5, 18, 13) + p('M3 10h18M7 15h3') },
  inbox: { ar: 'وارد', en: 'Inbox', group: 'general', body: p('M4 13l3-8h10l3 8v6H4zM4 13h5l1.5 2.5h3L15 13h5') },
  settings: { ar: 'إعدادات', en: 'Settings', group: 'general', body: p('M4 7h9M17 7h3M4 17h3M11 17h9') + c(15, 7, 2) + c(9, 17, 2) },
  printer: { ar: 'طباعة', en: 'Print', group: 'general', body: p('M7 9V3h10v6M7 17H4v-8h16v8h-3') + r(7, 14, 10, 7, 1) },
  pencil: { ar: 'تعديل', en: 'Edit', group: 'general', body: p('M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM13.5 7l3.5 3.5') },
  link: { ar: 'رابط', en: 'Link', group: 'general', body: p('M10 14a4 4 0 010-5.6l3-3a4 4 0 015.6 5.6l-1.6 1.6M14 10a4 4 0 010 5.6l-3 3A4 4 0 015.4 13L7 11.4') },
  camera: { ar: 'كاميرا', en: 'Camera', group: 'general', body: p('M3.5 8h4l1.5-3h6l1.5 3h4v11h-17z') + c(12, 13, 3.5) },
  qr: { ar: 'رمز QR', en: 'QR code', group: 'general', body: r(4, 4, 6, 6, 1) + r(14, 4, 6, 6, 1) + r(4, 14, 6, 6, 1) + p('M14 14h2.5v2.5M20 14v3M14 20h2.5M20 20h-.5') },
  alert: { ar: 'تحذير', en: 'Warning', group: 'general', body: p('M12 4l9 16H3zM12 10v4.5M12 17.3v.2') },
  flag: { ar: 'وصول', en: 'Arrival', group: 'general', body: p('M6 21V4h12l-3 4 3 4H6') },
  circle: { ar: 'لم يتم', en: 'To do', group: 'general', body: c(12, 12, 8.5) },
  sofa: { ar: 'انتظار', en: 'Waiting', group: 'general', body: p('M6 11V7a2 2 0 012-2h8a2 2 0 012 2v4M4 11a2 2 0 012 2v2h12v-2a2 2 0 114 0v5H2v-5a2 2 0 012-2zM5 18v2M19 18v2') },
  ban: { ar: 'ملغي', en: 'Cancelled', group: 'general', body: c(12, 12, 9) + p('M5.7 5.7l12.6 12.6') },
  check: { ar: 'تم', en: 'Check', group: 'general', body: p('M5 12.5l4.5 4.5L19 7.5') },
  star: { ar: 'نجمة', en: 'Star', group: 'general', body: p('M12 3.5l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.9l6.1-.8z') },
  shield: { ar: 'حماية', en: 'Shield', group: 'general', body: p('M12 3l7 3v5.5c0 4.5-3 8-7 9.5-4-1.5-7-5-7-9.5V6z') + p('M9 12l2.2 2.2L15.5 10') },
  clock: { ar: 'وقت', en: 'Clock', group: 'general', body: c(12, 12, 9) + p('M12 7v5l3.5 2') },
  phone: { ar: 'هاتف', en: 'Phone', group: 'general', body: p('M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z') },
  mail: { ar: 'بريد', en: 'Mail', group: 'general', body: r(3, 5, 18, 14) + p('M3.5 6.5L12 13l8.5-6.5') },
  pin: { ar: 'موقع', en: 'Location', group: 'general', body: p('M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z') + c(12, 9.5, 2.5) },
  calendar: { ar: 'تقويم', en: 'Calendar', group: 'general', body: r(3.5, 5, 17, 15) + p('M8 3v4M16 3v4M3.5 10h17') },
  'calendar-check': { ar: 'حجز مؤكد', en: 'Booked', group: 'general', body: r(3.5, 5, 17, 15) + p('M8 3v4M16 3v4M3.5 10h17M9 15l2 2 4-4') },
  users: { ar: 'فريق', en: 'Team', group: 'general', body: c(9, 8, 3.2) + p('M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6') + c(17, 9, 2.5) + p('M16.5 14.2c2.6.3 4.5 2.4 4.5 5.3') },
  user: { ar: 'شخص', en: 'Person', group: 'general', body: c(12, 8, 4) + p('M4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5') },
  heart: { ar: 'عناية', en: 'Care', group: 'general', body: p('M12 20s-8-4.8-8-10.5A4.5 4.5 0 0112 7a4.5 4.5 0 018 2.5C20 15.2 12 20 12 20z') },
  award: { ar: 'جودة', en: 'Quality', group: 'general', body: c(12, 9, 5.5) + p('M8.5 14l-1.5 7 5-2.5 5 2.5-1.5-7') },
  sparkles: { ar: 'تميّز', en: 'Sparkles', group: 'general', body: p('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z') + p('M19 16l.7 2 2 .7-2 .7L19 21l-.7-1.6-2-.7 2-.7z') },
  globe: { ar: 'عالمي', en: 'Globe', group: 'general', body: c(12, 12, 9) + p('M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18') },
  lock: { ar: 'خصوصية', en: 'Privacy', group: 'general', body: r(5, 11, 14, 10) + p('M8 11V8a4 4 0 018 0v3') },
  search: { ar: 'بحث', en: 'Search', group: 'general', body: c(10.5, 10.5, 6.5) + p('M15.5 15.5L21 21') },
  chat: { ar: 'محادثة', en: 'Chat', group: 'general', body: p('M4 5h16v11H9l-5 4z') },
  tag: { ar: 'سعر', en: 'Price', group: 'general', body: p('M3 12V4h8l10 10-8 8z') + c(7.5, 8.5, 1.2) },
  gift: { ar: 'عرض', en: 'Offer', group: 'general', body: r(4, 10, 16, 10) + p('M3 7h18v3H3zM12 7v13M12 7C9 7 8 3.5 10.5 3.5S12 7 12 7zM12 7c3 0 4-3.5 1.5-3.5S12 7 12 7z') },
  thumb: { ar: 'رضا العملاء', en: 'Satisfaction', group: 'general', body: p('M7 11v9H4v-9zM7 11l4-8c2 0 2.5 1.5 2 3.5L12.5 9H19a2 2 0 012 2.4l-1.5 7A2 2 0 0117.5 20H7') },
  percent: { ar: 'خصم', en: 'Discount', group: 'general', body: p('M19 5L5 19') + c(7, 7, 2.5) + c(17, 17, 2.5) },
  wallet: { ar: 'دفع', en: 'Payment', group: 'general', body: r(3, 6, 18, 14) + p('M3 10h18M16 15h2') },
  // medical
  stethoscope: { ar: 'كشف', en: 'Check-up', group: 'medical', body: p('M6 3v6a4 4 0 008 0V3M6 3H4M14 3h2M10 13v2a4 4 0 008 0v-1') + c(18, 12, 2) },
  tooth: { ar: 'أسنان', en: 'Dental', group: 'medical', body: p('M8 3c-2.5 0-4 2-4 4.5 0 3 1.5 4.5 2 7C6.5 17 7 21 8.5 21S10 16 12 16s1.5 5 3.5 5c1.5 0 2-4 2.5-6.5.5-2.5 2-4 2-7C20 5 18.5 3 16 3c-2 0-2.5 1-4 1S10 3 8 3z') },
  pill: { ar: 'دواء', en: 'Medicine', group: 'medical', body: p('M10.5 3.5a4.2 4.2 0 016 6l-7 7a4.2 4.2 0 01-6-6z') + p('M8 8l8 8') },
  flask: { ar: 'تحاليل', en: 'Lab', group: 'medical', body: p('M9 3h6M10 3v6L4.5 19a1.5 1.5 0 001.3 2h12.4a1.5 1.5 0 001.3-2L14 9V3') + p('M7.5 15h9') },
  scan: { ar: 'أشعة', en: 'Imaging', group: 'medical', body: p('M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3') + p('M8 12h8') },
  pulse: { ar: 'متابعة', en: 'Monitoring', group: 'medical', body: p('M3 12h4l2.5-6 4 12 2.5-6H21') },
  cross: { ar: 'رعاية صحية', en: 'Healthcare', group: 'medical', body: r(4, 4, 16, 16, 3) + p('M12 8v8M8 12h8') },
  // estate
  house: { ar: 'عقار', en: 'Property', group: 'estate', body: p('M3.5 11L12 4l8.5 7M5.5 9.5V20h13V9.5') + p('M10 20v-5h4v5') },
  building: { ar: 'مبنى', en: 'Building', group: 'estate', body: r(5, 3, 14, 18, 1.5) + p('M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3') },
  key: { ar: 'تسليم', en: 'Handover', group: 'estate', body: c(8, 12, 4.5) + p('M12.5 12H21M18 12v3.5M15.5 12v2.5') },
  map: { ar: 'خريطة', en: 'Map', group: 'estate', body: p('M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z') + p('M9 4v14M15 6.5v14') },
  // store
  bag: { ar: 'تسوّق', en: 'Shopping', group: 'store', body: p('M5 8h14l-1 12H6z') + p('M9 8V6.5a3 3 0 016 0V8') },
  cart: { ar: 'سلة', en: 'Cart', group: 'store', body: p('M3 4h2.5l2.2 11h10.6L21 8H6.5') + c(9.5, 19.5, 1.4) + c(17, 19.5, 1.4) },
  package: { ar: 'طرد', en: 'Parcel', group: 'store', body: p('M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z') + p('M3.5 7.5L12 12l8.5-4.5M12 12v9') },
  refresh: { ar: 'استبدال', en: 'Exchange', group: 'store', body: p('M20 11a8 8 0 00-14-4M4 13a8 8 0 0014 4M5 3v4h4M19 21v-4h-4') },
  // food
  utensils: { ar: 'مطعم', en: 'Restaurant', group: 'food', body: p('M6 3v7a2 2 0 004 0V3M8 3v18M17 3c-2 2-2.5 5-2.5 8h2.5v10') },
  coffee: { ar: 'مشروبات', en: 'Drinks', group: 'food', body: p('M4 8h12v6a5 5 0 01-5 5H9a5 5 0 01-5-5z') + p('M16 9h2.5a2.5 2.5 0 010 5H16M8 3v2M12 3v2') },
  flame: { ar: 'ساخن وطازج', en: 'Fresh & hot', group: 'food', body: p('M12 21c-4 0-6.5-2.6-6.5-6 0-3 2-4.5 3-7 1 1.5 1.5 2.5 3 3 0-3 1-5.5 3-7 .5 3.5 4 5.5 4 10 0 3.7-2.5 7-6.5 7z') },
  moped: { ar: 'توصيل', en: 'Delivery', group: 'food', body: c(6, 17, 3) + c(18, 17, 3) + p('M9 17h6l2-7h-4M13 10l-2-4H8') },
  // auto
  car: { ar: 'سيارة', en: 'Car', group: 'auto', body: p('M5 16V11l2-5h10l2 5v5M3 16h18v3H3z') + c(7.5, 16, 0.1) + p('M7 11h10') },
  wrench: { ar: 'صيانة', en: 'Maintenance', group: 'auto', body: p('M14.5 6.5a4 4 0 005 5l-8.5 8.5a2.1 2.1 0 01-3-3z') + p('M14 7a4 4 0 014-4l-2.5 2.5L17 7l1.5 1.5L21 6a4 4 0 01-4 4') },
  battery: { ar: 'بطارية', en: 'Battery', group: 'auto', body: r(3, 7, 16, 10) + p('M21 10v4M7 12h4M9 10v4') },
  gauge: { ar: 'فحص', en: 'Diagnostics', group: 'auto', body: p('M4 17a8 8 0 1116 0') + p('M12 17l4-5') },
  // learn
  book: { ar: 'كورس', en: 'Course', group: 'learn', body: p('M4 5.5C6 4 9 4 12 6v14c-3-2-6-2-8-.5zM20 5.5C18 4 15 4 12 6v14c3-2 6-2 8-.5z') },
  graduation: { ar: 'شهادة', en: 'Certificate', group: 'learn', body: p('M2.5 9L12 4l9.5 5L12 14z') + p('M6 11.5v4.5c3 2.5 9 2.5 12 0v-4.5M21.5 9v6') },
  play: { ar: 'فيديو', en: 'Video', group: 'learn', body: r(3, 5, 18, 14, 3) + p('M10 9.5v5l4.5-2.5z') },
  // build
  hammer: { ar: 'تنفيذ', en: 'Works', group: 'build', body: p('M14 5l5 5-2 2-5-5zM12 7L4.5 14.5a2 2 0 003 3L15 10M15 4l3-1 3 3-1 3') },
  ruler: { ar: 'مقايسة', en: 'Estimate', group: 'build', body: r(3, 8, 18, 8, 1.5) + p('M7 8v3M11 8v4M15 8v3M19 8v4') },
  paint: { ar: 'تشطيب', en: 'Finishing', group: 'build', body: r(4, 4, 13, 5, 1.5) + p('M17 6.5h3v6h-8v3M10 15.5h4V21h-4z') },
  helmet: { ar: 'سلامة', en: 'Safety', group: 'build', body: p('M4 16a8 8 0 0116 0M3 16h18v2.5H3zM12 8V4M9 9V6M15 9V6') },
  // service
  scissors: { ar: 'تجميل', en: 'Beauty', group: 'service', body: c(6, 6.5, 2.7) + c(6, 17.5, 2.7) + p('M8.4 8L20 18M8.4 16L20 6') },
  sparkle: { ar: 'نظافة', en: 'Cleaning', group: 'service', body: p('M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z') },
  // shipping
  truck: { ar: 'شحن', en: 'Shipping', group: 'shipping', body: p('M2 6h11v10H2zM13 9h4.5L21 12.5V16h-8') + c(6.5, 17.5, 2) + c(17, 17.5, 2) },
  route: { ar: 'تتبّع', en: 'Tracking', group: 'shipping', body: c(6, 18, 2.5) + c(18, 6, 2.5) + p('M8.5 18H15a3 3 0 000-6H9a3 3 0 010-6h6.5') },
  box: { ar: 'تسليم', en: 'Delivered', group: 'shipping', body: p('M4 7l8-4 8 4v10l-8 4-8-4z') + p('M4 7l8 4 8-4M12 11v10') },
  cod: { ar: 'تحصيل عند التسليم', en: 'Cash on delivery', group: 'shipping', body: r(3, 7, 18, 11) + c(12, 12.5, 2.7) + p('M6 10v.01M18 15v.01') },
  // business
  briefcase: { ar: 'أعمال', en: 'Business', group: 'business', body: r(3, 7, 18, 13) + p('M9 7V5a1.5 1.5 0 011.5-1.5h3A1.5 1.5 0 0115 5v2M3 13h18') },
  chart: { ar: 'نمو', en: 'Growth', group: 'business', body: p('M4 20h16M6 17v-5M11 17V8M16 17v-8') + p('M5 8l5-4 4 3 5-4') },
  target: { ar: 'هدف', en: 'Goal', group: 'business', body: c(12, 12, 9) + c(12, 12, 5) + c(12, 12, 1.2) },
  bulb: { ar: 'فكرة', en: 'Idea', group: 'business', body: p('M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0012 3z') },
  megaphone: { ar: 'تسويق', en: 'Marketing', group: 'business', body: p('M3 10v4h3l8 4V6L6 10zM17 9a4 4 0 010 6M7 14l1 5h2.5l-1-4.5') },
};
export const ICON_KEYS = Object.keys(ICONS) as readonly string[];
export const isIconKey = (k: unknown): k is string => typeof k === 'string' && Object.prototype.hasOwnProperty.call(ICONS, k);
export const ICON_GROUPS: Record<IconDef['group'], { ar: string; en: string }> = {
  general: { ar: 'عام', en: 'General' }, medical: { ar: 'طبي', en: 'Medical' }, estate: { ar: 'عقارات', en: 'Real estate' }, store: { ar: 'متجر', en: 'Store' }, food: { ar: 'مطاعم', en: 'Food' },
  auto: { ar: 'سيارات', en: 'Auto' }, learn: { ar: 'تعليم', en: 'Learning' }, build: { ar: 'مقاولات', en: 'Construction' }, service: { ar: 'خدمات', en: 'Services' }, shipping: { ar: 'شحن', en: 'Shipping' }, business: { ar: 'أعمال', en: 'Business' },
};
/** Complete <svg> markup for an icon (used by server-rendered pages: no client JavaScript). */
export const iconSvg = (key: string, size = 24): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${(ICONS[key] ?? ICONS.star).body}</svg>`;
