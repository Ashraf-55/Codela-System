/**
 * The website template library (plan 6.1). A template is a set of DESIGN DECISIONS, not a new page: where the hero image goes, how cards,
 * buttons and the header look, which font, how airy, and (for stores) what comes first. Changing template never touches content or products.
 * `legacy` templates keep the exact look of the four original keys, so published sites do not change shape.
 */
export type HeroStyle = 'split' | 'cover' | 'centered';
export type CardStyle = 'elevated' | 'flat' | 'outline' | 'glass';
export type ButtonStyle = 'pill' | 'rounded' | 'square';
export type Surface = 'light' | 'tinted' | 'dark';
export interface TemplateDesign { hero: HeroStyle; cards: CardStyle; buttons: ButtonStyle; header: 'solid' | 'transparent' | 'centered'; font: 'default' | 'serif' | 'rounded' | 'mono'; density: 'airy' | 'compact'; surface: Surface; columns: 3 | 4 }
export interface TemplateDef {
  key: string; premium: boolean; legacy: boolean; ar: string; en: string; descAr: string; descEn: string;
  products: 'all' | string[]; design: TemplateDesign;
  /** suggested colours (the owner can change them) */ palette?: { primary: string; accent: string };
  /** sections that should come first for this template's purpose (the rest keep their order) */ firstSections?: string[];
}
const d = (x: Partial<TemplateDesign>): TemplateDesign => ({ hero: 'split', cards: 'elevated', buttons: 'rounded', header: 'solid', font: 'default', density: 'airy', surface: 'light', columns: 3, ...x });

export const TEMPLATE_LIBRARY: TemplateDef[] = [
  // the four original keys: same look as before, now with Arabic names and a description
  { key: 'classic', premium: false, legacy: true, ar: 'كلاسيكي', en: 'Classic', descAr: 'التصميم الحالي المعتاد: بسيط وواضح ويناسب أي نشاط.', descEn: 'The familiar current design: simple, clear, fits any business.', products: 'all', design: d({}) },
  { key: 'modern', premium: false, legacy: true, ar: 'عصري', en: 'Modern', descAr: 'خلفيات ملوّنة وأزرار بارزة بشكل عصري.', descEn: 'Colour-backed header and bold buttons.', products: 'all', design: d({ surface: 'tinted' }) },
  { key: 'premium-clinic', premium: true, legacy: true, ar: 'بريميوم — عيادات ومراكز', en: 'Premium — clinics', descAr: 'قالب مميّز بخلفية متدرّجة، مناسب للعيادات والمراكز.', descEn: 'Premium gradient look suited to clinics and centres.', products: 'all', design: d({ hero: 'centered', surface: 'dark' }) },
  { key: 'premium-store', premium: true, legacy: true, ar: 'بريميوم — متاجر', en: 'Premium — stores', descAr: 'القالب المميّز المعتاد للمتاجر.', descEn: 'The familiar premium look for stores.', products: 'all', design: d({ hero: 'centered', surface: 'dark' }) },
  // new, for every product
  { key: 'wave', premium: false, legacy: false, ar: 'موجة', en: 'Wave', descAr: 'صورة غلاف كبيرة بعرض الصفحة وبطاقات بارزة وأزرار دائرية. الأنسب لجذب الانتباه.', descEn: 'A full-width cover image, raised cards and pill buttons. Best for first impressions.', products: 'all',
    design: d({ hero: 'cover', cards: 'elevated', buttons: 'pill', header: 'transparent' }) },
  { key: 'clean', premium: false, legacy: false, ar: 'نقي', en: 'Clean', descAr: 'مساحات بيضاء وبطاقات بحدود رفيعة. هادئ ومرتب ويناسب الأنشطة المهنية.', descEn: 'White space and thin-bordered cards. Calm and orderly for professional businesses.', products: 'all',
    design: d({ hero: 'split', cards: 'outline', buttons: 'rounded', header: 'solid' }) },
  { key: 'bold', premium: false, legacy: false, ar: 'جريء', en: 'Bold', descAr: 'عنوان كبير في المنتصف وألوان قوية وأزرار حادة.', descEn: 'A big centred headline, strong colour and square buttons.', products: 'all',
    design: d({ hero: 'centered', cards: 'flat', buttons: 'square', header: 'centered', surface: 'dark', density: 'compact' }) },
  { key: 'soft', premium: false, legacy: false, ar: 'ناعم', en: 'Soft', descAr: 'خط مدوّر وزوايا ناعمة وخلفيات فاتحة بلون النشاط.', descEn: 'Rounded type, soft corners and light tinted backgrounds.', products: 'all',
    design: d({ hero: 'split', cards: 'glass', buttons: 'pill', header: 'solid', font: 'rounded', surface: 'tinted' }) },
  // stores: six real alternatives (plan 6.1: at least 4-6 for the store)
  { key: 'store-grid', premium: false, legacy: false, ar: 'المتجر — شبكة', en: 'Store — grid', descAr: 'المنتجات أولًا في شبكة من 4 أعمدة، مناسب لكتالوج كبير.', descEn: 'Products first in a four-column grid, for a large catalogue.', products: ['ecommerce'],
    design: d({ hero: 'split', cards: 'outline', buttons: 'rounded', columns: 4, density: 'compact' }), firstSections: ['products', 'hero'] },
  { key: 'store-boutique', premium: false, legacy: false, ar: 'المتجر — بوتيك', en: 'Store — boutique', descAr: 'خط أنيق وصور كبيرة، مناسب للأزياء والهدايا والمنتجات الفاخرة.', descEn: 'Elegant type and large images, for fashion, gifts and premium goods.', products: ['ecommerce'],
    design: d({ hero: 'cover', cards: 'flat', buttons: 'square', font: 'serif', header: 'centered' }), palette: { primary: '#3b2f2f', accent: '#b8860b' } },
  { key: 'store-fresh', premium: false, legacy: false, ar: 'المتجر — طازج', en: 'Store — fresh', descAr: 'ألوان خضراء مريحة وبطاقات ناعمة، مناسب للأغذية والمنتجات الطبيعية.', descEn: 'Calm greens and soft cards, for food and natural products.', products: ['ecommerce'],
    design: d({ hero: 'cover', cards: 'glass', buttons: 'pill', font: 'rounded', surface: 'tinted' }), palette: { primary: '#166534', accent: '#ea580c' } },
  { key: 'store-minimal', premium: false, legacy: false, ar: 'المتجر — مينيمال', en: 'Store — minimal', descAr: 'بسيط جدًا: صور المنتجات تتحدث. بدون زخارف.', descEn: 'Very plain: the product photos do the talking.', products: ['ecommerce'],
    design: d({ hero: 'centered', cards: 'flat', buttons: 'square', header: 'centered', density: 'airy', columns: 4 }), palette: { primary: '#111827', accent: '#6b7280' } },
  { key: 'store-vivid', premium: false, legacy: false, ar: 'المتجر — ملوّن', en: 'Store — vivid', descAr: 'ألوان حيوية وأزرار دائرية، مناسب للألعاب والإكسسوارات والعروض.', descEn: 'Vivid colour and pill buttons, for toys, accessories and promotions.', products: ['ecommerce'],
    design: d({ hero: 'cover', cards: 'elevated', buttons: 'pill', header: 'transparent', surface: 'tinted' }), palette: { primary: '#7c3aed', accent: '#f59e0b' } },
  { key: 'store-catalog', premium: false, legacy: false, ar: 'المتجر — كتالوج', en: 'Store — catalogue', descAr: 'كروت مضغوطة بحدود وأسعار بارزة، مناسب للمنتجات الكثيرة والجملة.', descEn: 'Compact bordered cards with prominent prices, for large ranges and wholesale.', products: ['ecommerce'],
    design: d({ hero: 'split', cards: 'outline', buttons: 'rounded', density: 'compact', columns: 4 }), firstSections: ['products'] },
  // a few product-specific variations
  { key: 'care-calm', premium: false, legacy: false, ar: 'رعاية هادئة', en: 'Calm care', descAr: 'ألوان زرقاء/خضراء هادئة، صورة الطبيب والحجز في المقدمة.', descEn: 'Calm blue-green, doctor photo and booking up front.', products: ['medical', 'booking'],
    design: d({ hero: 'split', cards: 'outline', buttons: 'pill', font: 'rounded', surface: 'light', density: 'airy' }), palette: { primary: '#0e7490', accent: '#16a34a' } },
  { key: 'estate-showcase', premium: false, legacy: false, ar: 'معرض عقاري', en: 'Property showcase', descAr: 'صور كبيرة للعقارات وبحث واضح في أعلى الصفحة.', descEn: 'Large property photos and a clear search at the top.', products: ['realestate', 'construction'],
    design: d({ hero: 'cover', cards: 'elevated', buttons: 'square', header: 'transparent', font: 'serif' }), palette: { primary: '#1e3a8a', accent: '#b45309' } },
  { key: 'menu-warm', premium: false, legacy: false, ar: 'منيو دافئ', en: 'Warm menu', descAr: 'ألوان دافئة وصور أكل كبيرة وتصنيفات واضحة.', descEn: 'Warm colours, big food photos and clear categories.', products: ['restaurant'],
    design: d({ hero: 'cover', cards: 'elevated', buttons: 'pill', font: 'rounded', surface: 'tinted' }), palette: { primary: '#9a3412', accent: '#ca8a04' } },
];
export const TEMPLATE_KEYS = TEMPLATE_LIBRARY.map((t) => t.key);
export const templateByKey = (key: string) => TEMPLATE_LIBRARY.find((t) => t.key === key);
/** Templates a business of this product can choose from: the general ones plus those made for its product. */
export const templatesFor = (product: string) => TEMPLATE_LIBRARY.filter((t) => t.products === 'all' || t.products.includes(product));
export const LEGACY_TEMPLATE_KEYS = TEMPLATE_LIBRARY.filter((t) => t.legacy).map((t) => t.key);
