import type { CSSProperties, ReactNode } from 'react';
import { PRODUCT_THEMES, type ProductSlug } from '@codela/design';
import './scene.css';

/** The signature drawing of each product: one animated SVG from the world of the business (plan 5.5). The only copy: the site hero, the dashboard
 *  banner and the Codela home page all use it. Drawn for right-to-left (the art sits on the left, the words on the right) and mirrored for
 *  left-to-right, so it never contains letters. Colours are classes (scene.css) made from the business's own brand colours. Motion lives in
 *  scene.css too: transform, opacity and line drawing only, and all of it stops with "reduce motion". */
const r1 = (n: number) => Math.round(n * 10) / 10;
const times = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const delay = (s: number) => `style="animation-delay:${r1(s)}s"`;
const polar = (cx: number, cy: number, r: number, deg: number) => [r1(cx + r * Math.cos((deg * Math.PI) / 180)), r1(cy + r * Math.sin((deg * Math.PI) / 180))] as const;

function medical() {
  return `<circle class="s-t2" cx="330" cy="380" r="330"/><circle class="s-t1" cx="330" cy="380" r="215"/>
  <g class="s-line" stroke-width="26"><path class="s-p" d="M150 40v120c0 130 190 130 190 0V40"/><path class="s-p" d="M245 258c0 170 40 260 160 250s110-190 200-170"/></g>
  <g class="s-ink"><rect x="126" y="6" width="48" height="58" rx="22"/><rect x="316" y="6" width="48" height="58" rx="22"/><circle cx="245" cy="262" r="24"/></g>
  <g transform="translate(618 350)">${[0, 1, 2].map((i) => `<circle class="s-ring" r="92" ${delay(i * 1.2)}/>`).join('')}<circle class="s-ink" r="92"/><circle class="s-white" r="70"/><g class="s-beat"><path class="s-af" d="M0 40C-52 8-46-34-20-34-8-34 0-22 0-14c0-8 8-20 20-20 26 0 32 42-20 74z"/></g></g>
  <path class="s-ecg s-t3l" d="M0 640h1440"/><path class="s-ecg s-run" pathLength="100" d="M0 640h250l26-44 30 88 42-196 44 230 30-78h190l22-38 26 76 38-168 40 200 26-70h676"/>
  <g class="s-float"><g transform="rotate(-32 90 560)"><rect class="s-af" x="30" y="534" width="120" height="50" rx="25"/><path class="s-white" d="M90 534h35a25 25 0 010 50H90z"/></g></g>
  <g class="s-float" ${delay(-2)}><path class="s-pf" d="M470 90h30v30h30v30h-30v30h-30v-30h-30v-30h30z"/></g><g class="s-float" ${delay(-4)}><path class="s-af" d="M704 150h16v16h16v16h-16v16h-16v-16h-16v-16h16z"/></g>`;
}

function realestate() {
  // [x, width, height, layer]: back row first
  const far = [[0, 90, 230], [84, 70, 310], [160, 110, 200], [276, 64, 380], [346, 96, 260], [450, 80, 330], [536, 110, 220], [652, 70, 290], [728, 120, 190], [854, 80, 240], [940, 120, 170], [1066, 70, 230], [1142, 110, 160], [1258, 80, 210], [1344, 96, 150]];
  const near = [[-10, 130, 330, 5], [136, 104, 450, 4], [256, 150, 280, 5], [422, 92, 520, 3], [528, 140, 360, 5], [684, 100, 250, 4]];
  const base = 640; let k = 0;
  const lit: string[] = ['', '', '', '']; // the windows as four outlines: one always lit, three that go on and off in turn
  for (const [x, w, h, cols] of near) { const step = (w - 20) / cols; for (let r = 0; r < Math.floor((h - 40) / 38); r++) for (let c = 0; c < cols; c++) {
    k = (k * 7 + 5) % 23; if (k % 3) lit[k % 3 === 1 ? 0 : 1 + (k % 4) % 3] += `M${Math.round(x + 14 + c * step)} ${base - h + 26 + r * 38}h${Math.round(step - 10)}v20h-${Math.round(step - 10)}z`; } }
  const windows = lit.map((d, i) => `<path class="s-win${i ? ' s-tw' : ''}" ${i ? delay(i * -3) : ''} d="${d}"/>`).join('');
  const palm = (x: number, y: number, s: number) => `<g class="s-ink" transform="translate(${x} ${y}) scale(${s})"><path d="M-5 0c6-50 0-90 8-130h7c-4 50 4 80 0 130z"/><g class="s-sway">${[-160, -125, -90, -55, -20].map((a) => `<path transform="translate(6 -130) rotate(${a + 90})" d="M0 0c-14-26-12-56 0-78 12 22 14 52 0 78z"/>`).join('')}</g></g>`;
  return `<circle class="s-sun" cx="560" cy="400" r="150"/><circle class="s-glow" cx="560" cy="400" r="260"/><path class="s-cloud s-drift" d="M80 170h210M180 194h170M860 130h180M930 152h210"/>
  <g class="s-far">${far.map(([x, w, h]) => `<rect x="${x}" y="${base - h}" width="${w}" height="${h}"/>`).join('')}</g>
  <g class="s-near">${near.map(([x, w, h]) => `<rect x="${x}" y="${base - h}" width="${w}" height="${h}"/>`).join('')}<path d="M168 190h40v-46h-4l-6-60-6 60h-24zM456 120h24V60h-3l-9-54-9 54h-3z"/></g>${windows}
  <rect class="s-water" y="${base}" width="1440" height="120"/><g class="s-shimmer">${times(9, (i) => `<rect x="${430 + ((i * 53) % 170)}" y="${652 + i * 11}" width="${60 + ((i * 37) % 90)}" height="4" rx="2" ${delay(i * -0.6)}/>`).join('')}</g>
  ${palm(760, 648, 1)}${palm(128, 648, 0.8)}${palm(236, 650, 0.7)}`;
}

function ecommerce() {
  const T = 253.4; const cls = ['s-c1', 's-c2', 's-c3', 's-c4', 's-c2', 's-c5', 's-c1', 's-c3', 's-c5', 's-c3', 's-c4', 's-c1'];
  const art = [
    `<path class="s-white" d="M-62-34H62l12 116H-74z"/><path class="s-ol" d="M-30-34v-18a30 30 0 0160 0v18"/><path class="s-ol" d="M-24 10a24 24 0 0048 0"/>`, // bag
    `<rect class="s-ink" x="-20" y="-92" width="40" height="34" rx="5"/><rect class="s-white" x="-10" y="-60" width="20" height="16"/><rect class="s-white" x="-56" y="-46" width="112" height="130" rx="18"/><path class="s-c4" d="M-42 14h84v52a8 8 0 01-8 8h-68a8 8 0 01-8-8z"/>`, // perfume
    `<circle class="s-white" r="78"/><circle class="s-ink" r="66"/><circle class="s-white" r="6"/><path class="s-hand" d="M0 0v-44"/><path class="s-hand s-hand2" d="M0 0v-54"/><path class="s-ol" d="M-14-104h28"/>`, // clock
    `<path class="s-ol" stroke-width="16" d="M-66 20v-24a66 66 0 01132 0v24"/><rect class="s-white" x="-84" y="10" width="40" height="72" rx="18"/><rect class="s-white" x="44" y="10" width="40" height="72" rx="18"/>`, // headphones
    `<rect class="s-white" x="-68" y="-22" width="136" height="100" rx="6"/><path class="s-ink" d="M-80-52H80v34H-80zM-12-52h24V78h-24z"/><path class="s-ol" d="M0-54C-50-110-66-54 0-54 66-54 50-110 0-54"/>`, // gift
    `<g>${times(8, (i) => `<ellipse class="s-white" cy="-46" rx="20" ry="34" transform="rotate(${i * 45})"/>`).join('')}<circle class="s-c3" r="26"/></g>`, // flower
  ];
  return `<g>${times(12, (i) => { const c = i % 3, row = Math.floor(i / 3); const x = c * T, y = row * 190; const a = i % 2 === 0 ? art[(i / 2) % 6] : null;
    const pattern = [`<path class="s-pat" d="M0 0h${T}v190z"/>`, `<circle class="s-pat" cx="${T / 2}" cy="190" r="110"/>`, `<path class="s-pat" d="M0 0a190 190 0 00190 190H0z"/>`][i % 3];
    return `<g transform="translate(${r1(x)} ${y})"><rect class="${cls[i]}" width="${T + 0.6}" height="190.6"/>${a ? `<g transform="translate(${T / 2} 95) scale(.82)"><g class="${i % 4 === 0 ? 's-bob' : 's-tilt'}" ${delay(i * -0.7)}>${a}</g></g>` : `<g class="s-tile" ${delay(i * -1.1)}>${pattern}</g>`}</g>`; }).join('')}</g>
  <g class="s-swing" style="transform-origin:800px 0"><path class="s-ol" stroke-width="3" d="M800 0v120"/><path class="s-c2" d="M800 112l44 40v96h-88v-96z"/><circle class="s-white" cx="800" cy="146" r="8"/><path class="s-ol" d="M782 220l36-34" stroke-width="7"/><circle class="s-white" cx="784" cy="190" r="7"/><circle class="s-white" cx="816" cy="216" r="7"/></g>`;
}

function restaurant() {
  const cx = 350, cy = 380; const leaf = 'M0 0c-16-20-14-48 0-66 14 18 16 46 0 66z';
  const ring = (n: number, r: number, f: (i: number) => string) => times(n, (i) => { const [x, y] = polar(cx, cy, r, (360 / n) * i); return `<g transform="translate(${x} ${y}) rotate(${r1((360 / n) * i + 90)})">${f(i)}</g>`; }).join('');
  const lemon = `<circle class="s-lem" r="38"/><circle class="s-cream" r="32"/>${times(8, (i) => `<path class="s-lem" transform="rotate(${i * 45})" d="M0-4c-8-8-8-20 0-26 8 6 8 18 0 26z"/>`).join('')}`;
  const tomato = `<circle class="s-tom" r="34"/><circle class="s-tom2" r="25"/>${[0, 120, 240].map((a) => `<ellipse class="s-tom" cy="-13" rx="7" ry="9" transform="rotate(${a})"/>`).join('')}`;
  const skewer = `<rect class="s-wood" x="-4" y="-150" width="8" height="300" rx="4"/>${times(5, (i) => `<rect class="${i % 2 ? 's-green' : 's-meat'}" x="-${i % 2 ? 24 : 32}" y="${-112 + i * 46}" width="${i % 2 ? 48 : 64}" height="40" rx="${i % 2 ? 8 : 16}"/>`).join('')}`;
  return `<circle class="s-table" cx="${cx}" cy="${cy}" r="520"/><circle class="s-shadow" cx="${cx + 14}" cy="${cy + 22}" r="332"/><circle class="s-cream" cx="${cx}" cy="${cy}" r="330"/><circle class="s-rim" cx="${cx}" cy="${cy}" r="300"/><circle class="s-rim s-dots" cx="${cx}" cy="${cy}" r="316"/><circle class="s-plate" cx="${cx}" cy="${cy}" r="262"/>
  <g class="s-spin" style="transform-origin:${cx}px ${cy}px">${ring(14, 214, (i) => `<path class="${i % 2 ? 's-green' : 's-green2'}" d="${leaf}" transform="rotate(${i % 2 ? 24 : -18})"/>`)}${ring(4, 196, (i) => (i % 2 ? lemon : tomato))}
    <g transform="translate(${cx - 62} ${cy}) rotate(-14)">${skewer}</g><g transform="translate(${cx + 62} ${cy}) rotate(12)">${skewer}</g>${ring(9, 128, () => '<circle class="s-pom" r="7"/>')}</g>
  <g transform="translate(700 180)"><circle class="s-cream" r="92"/><circle class="s-hum" r="74"/><path class="s-swirl" d="M0-6a14 14 0 1116 12 32 32 0 11-44-30 50 50 0 1160 60"/><circle class="s-tom" cx="30" cy="34" r="6"/><circle class="s-green" cx="-34" cy="24" r="6"/></g>
  <g transform="translate(716 596)"><circle class="s-cream" r="66"/><circle class="s-tea" r="52"/><ellipse class="s-gleam" cx="-14" cy="-18" rx="18" ry="8"/></g>
  <g class="s-steam">${[0, 1, 2].map((i) => `<path d="M${690 + i * 24} 540c-18-26 16-40 0-68s14-38 2-58" ${delay(i * -1.4)}/>`).join('')}</g>
  <g class="s-metal" transform="translate(806 380) rotate(6)"><rect x="-5" y="-20" width="10" height="190" rx="5"/><path d="M-22-160v90c0 22 12 34 22 34s22-12 22-34v-90h-7v84h-9v-84h-12v84h-9v-84z"/></g>`;
}

function automotive() {
  const wheel = (x: number) => `<g transform="translate(${x} 560)"><circle class="s-tyre" r="82"/><circle class="s-rimm" r="56"/><g class="s-wheel">${times(5, (i) => `<path class="s-tyre" transform="rotate(${i * 72})" d="M-13-12l-6-38h38l-6 38z"/>`).join('')}</g><circle class="s-af" r="9"/></g>`;
  const arc = (r: number, a: number, b: number) => { const [x1, y1] = polar(420, 420, r, a); const [x2, y2] = polar(420, 420, r, b); return `M${x1} ${y1}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x2} ${y2}`; };
  return `<g class="s-gauge"><path class="s-dialbg" d="${arc(360, 180, 360)}"/><path class="s-red" d="${arc(360, 306, 360)}"/>${times(37, (i) => { const a = 180 + i * 5; const big = i % 4 === 0; const [x1, y1] = polar(420, 420, big ? 290 : 312, a); const [x2, y2] = polar(420, 420, 332, a); return `<path class="${big ? 's-tk s-tkb' : 's-tk'}${a >= 306 ? ' s-tkr' : ''}" d="M${x1} ${y1}L${x2} ${y2}"/>`; }).join('')}<g class="s-needle" style="transform-origin:420px 420px"><path class="s-af" d="M414 420l4-300h4l4 300z"/></g></g>
  <rect class="s-road" y="636" width="1440" height="124"/><path class="s-lane" d="M0 700h1600"/>
  <g transform="matrix(-.92 0 0 .92 878 50)"><path class="s-beam" d="M92 484L-620 430v300L92 520z"/>
  <path class="s-body" d="M84 556c-8-44-4-78 30-92 60-22 120-30 176-34 60-62 120-104 210-108 118-6 200 22 268 92 60 8 96 24 104 62 6 30 8 56 2 78l-24 10H110z"/>
  <path class="s-glass" d="M330 428c46-44 92-72 150-76l6 78zM508 351c84-2 140 18 188 66l-184 12z"/><path class="s-edge" pathLength="100" d="M84 540c-6-40 0-64 30-76 60-22 120-30 176-34 60-62 120-104 210-108 118-6 200 22 268 92 60 8 96 24 104 62"/><path class="s-crease" d="M118 500c210-34 470-40 736-18M496 432l10 108M700 424c10 44 4 86-8 112"/>
  <path class="s-lamp" d="M90 492c26-16 54-20 82-20-10 22-40 36-84 38z"/><path class="s-red2" d="M872 470l-50-14c6 20 22 34 52 36z"/>${wheel(262)}${wheel(690)}</g>`;
}

function learning() {
  const L = (d: string, i: number, c = '') => `<path class="s-chalk ${c}" pathLength="100" d="${d}" ${delay(i * 0.28)}/>`;
  return `<rect class="s-frame" x="-20" y="716" width="1480" height="60"/>
  ${L('M330 250L70 350l260 100 260-100z', 0)}${L('M170 392v110c0 34 72 62 160 62s160-28 160-62V392', 1)}${L('M330 350l214 30v110', 2, 's-ck2')}${L('M530 490h28l10 62h-48z', 3, 's-ck2')}
  ${L('M80 90l170 0-170-68z M80 90v-14h16', 4, 's-ck3')}${L('M190 90a60 60 0 00-6-26', 4.6, 's-ck3')}
  ${L('M640 640V470M640 640h210', 5)}${L('M640 560c26-90 52-90 78 0s52 90 78 0 26-70 40-80', 6, 's-ck2')}
  <g class="s-orbit" style="transform-origin:720px 200px">${L('M600 200a120 44 0 10240 0 120 44 0 10-240 0', 6.5, 's-ck3')}<g transform="rotate(60 720 200)">${L('M600 200a120 44 0 10240 0 120 44 0 10-240 0', 7, 's-ck3')}</g><g transform="rotate(-60 720 200)">${L('M600 200a120 44 0 10240 0 120 44 0 10-240 0', 7.5, 's-ck3')}</g></g><circle class="s-ckf" cx="720" cy="200" r="15"/>
  ${L('M410 60c40-22 84-22 110 0v88c-30-20-70-20-110 0zM410 60c-40-22-84-22-110 0v88c30-20 70-20 110 0z', 8)}
  ${L('M90 620c30-30 70-34 104-10M80 660h150', 9, 's-ck2')}${L('M560 60l12 24 26 4-19 18 5 26-24-12-24 12 5-26-19-18 26-4z', 9.5, 's-ck2')}
  <g><rect class="s-ckf" x="110" y="704" width="96" height="14" rx="6"/><rect class="s-ckf2" x="226" y="704" width="60" height="14" rx="6"/><rect class="s-ckf3" x="420" y="698" width="120" height="20" rx="4"/></g>`;
}

function construction() {
  const fx = 70, fw = 430, floors = 6; const top = 690 - floors * 82;
  const frame = times(floors, (f) => { const y = 690 - (f + 1) * 82; return `<path class="s-bp s-raise" pathLength="100" ${delay(f * 0.45)} d="M${fx} ${y}h${fw}M${fx} ${y}v82M${fx + fw} ${y}v82${times(4, (c) => `M${fx + ((c + 1) * fw) / 5} ${y}v82`).join('')}"/>${f < 4 ? times(5, (c) => ((f * 3 + c) % 4 === 1 ? '' : `<rect class="${(f + c) % 3 ? 's-bpf' : 's-bpf2'}" x="${fx + 10 + (c * fw) / 5}" y="${y + 14}" width="${fw / 5 - 20}" height="54"/>`)).join('') : ''}`; }).join('');
  const mast = times(14, (i) => `M600 ${690 - i * 40}l44-40M644 ${690 - i * 40}l-44-40`).join(''); const jib = times(17, (i) => `M${600 - i * 34} 130l-17-34-17 34`).join('');
  return `${frame}<path class="s-dim" d="M${fx} 722h${fw}M${fx} 710v24M${fx + fw} 710v24M36 ${top}v${690 - top}M24 ${top}h24M24 690h24"/><path class="s-dim" d="M0 690h1440"/>
  <g class="s-crane"><path d="M600 690V96M644 690V96${mast}M578 690h88"/><path d="M890 130H22M600 96h-560${jib}M622 30l-440 66M622 30l250 100M600 96l22-66 22 66"/><rect class="s-af" x="800" y="130" width="84" height="54"/><rect class="s-af" x="650" y="134" width="52" height="46"/></g>
  <g class="s-trolley"><rect class="s-af" x="330" y="128" width="44" height="14"/><g class="s-hoist"><path class="s-cable" d="M352 140v-300M352 140v78"/><path class="s-cable" d="M352 214l-62 34M352 214l62 34"/><path class="s-af" d="M278 248h148v12h-148zM290 264h124v10H290zM278 278h148v12h-148z"/></g></g>
  <path class="s-bpf" d="M760 690v-60h36v60zM810 690v-34h60v34z"/>`;
}

function booking() {
  const cx = 370, cy = 380; const petal = 'M0-92C-66-150-62-262 0-318 62-262 66-150 0-92z'; const inner = 'M0-70c-34-34-32-92 0-124 32 32 34 90 0 124z';
  return `<circle class="s-t2" cx="${cx}" cy="${cy}" r="372"/><g transform="translate(${cx} ${cy})"><g class="s-bloom">${times(12, (i) => `<g transform="rotate(${i * 30})"><path class="${i === 10 ? 's-pf s-pick' : i % 2 ? 's-petal2' : 's-petal'}" d="${petal}" ${delay(i * 0.09)}/></g>`).join('')}</g>${times(12, (i) => `<path class="s-inner" transform="rotate(${i * 30 + 15})" d="${inner}"/>`).join('')}
  <circle class="s-white" r="96"/>${times(12, (i) => `<path class="s-tickd" transform="rotate(${i * 30})" d="M0-84v${i % 3 ? 8 : 16}"/>`).join('')}<path class="s-hd" transform="rotate(300)" d="M0 8v-50"/><g class="s-minute"><path class="s-hd s-hd2" d="M0 12v-74"/></g><circle class="s-pf" r="8"/>
  <g transform="rotate(300)"><g class="s-tick"><circle class="s-white" cy="-226" r="30"/><path class="s-ckk" transform="translate(0 -226) rotate(-300)" d="M-12 1l9 9 16-18"/></g></g></g>
  ${[[760, 130, 40], [800, 560, -30], [700, 690, 80], [90, 60, 200]].map(([x, y, a], i) => `<g class="s-float" ${delay(i * -1.7)}><path class="${i % 2 ? 's-petal2' : 's-petal'}" transform="translate(${x} ${y}) rotate(${a}) scale(.24)" d="${petal}"/></g>`).join('')}`;
}

function fleet() {
  const hubs: [number, number, number][] = [[150, 170, 13], [420, 110, 9], [330, 380, 18], [610, 270, 11], [130, 590, 11], [520, 610, 13], [770, 470, 10], [800, 130, 8]];
  const routes = ['M150 170C230 220 240 330 330 380', 'M330 380C420 330 520 330 610 270', 'M330 380C300 480 200 520 130 590', 'M330 380C400 470 430 580 520 610', 'M520 610C620 610 700 560 770 470', 'M610 270C680 240 740 190 800 130', 'M150 170C240 90 330 80 420 110', 'M610 270C690 320 740 390 770 470'];
  const truck = `<g><rect class="s-white" x="-26" y="-13" width="34" height="26" rx="3"/><path class="s-af" d="M10-11h11l8 9v13H10z"/></g>`;
  return `<g class="s-streets"><g transform="rotate(-14 420 380)">${times(13, (i) => `<path d="M-200 ${-60 + i * 74}h1700"/>`).join('')}${times(18, (i) => `<path d="M${-160 + i * 92}-120v1100"/>`).join('')}</g></g>
  <path class="s-river" d="M250-20C300 120 180 240 250 340s40 160 0 240 60 130 40 220"/>
  ${routes.map((d) => `<path class="s-rt" d="${d}"/><path class="s-rtm" d="${d}"/>`).join('')}
  ${hubs.map(([x, y, r], i) => `<g transform="translate(${x} ${y})"><circle class="s-ring" r="${r}" ${delay(i * 0.5)}/><circle class="s-hub" r="${r}"/><circle class="s-ink" r="${r / 2.4}"/></g>`).join('')}
  ${[0, 1, 3, 4, 6].map((n, i) => `<g class="s-truck" style="offset-path:path('${routes[n]}');animation-duration:${7 + i * 1.6}s;animation-delay:${i * -2.3}s">${truck}</g>`).join('')}
  <g class="s-float"><path class="s-af" d="M610 170c-34 0-58 25-58 56 0 40 58 84 58 84s58-44 58-84c0-31-24-56-58-56z"/><circle class="s-white" cx="610" cy="226" r="22"/></g>`;
}

function business() {
  const W = 74, H = 37; const heights = [[330, 160, 230, 70], [190, 420, 120, 90], [250, 100, 170, 60], [80, 130, 60, 40]]; let out = '';
  heights.forEach((row, gy) => row.forEach((h, gx) => { const x = 430 + (gx - gy) * W * 1.08, y = 360 + (gx + gy) * H * 1.08; const hot = h === 420 || h === 170; const n = gx + gy;
    out += `<g class="s-rise" ${delay(n * 0.13)}><path class="${hot ? 's-a1' : 's-b1'}" d="M${r1(x)} ${r1(y - h)}l${W} ${H}-${W} ${H}-${W}-${H}z"/><path class="${hot ? 's-a2' : 's-b2'}" d="M${r1(x - W)} ${r1(y - h + H)}l${W} ${H}v${h}l-${W}-${H}z"/><path class="${hot ? 's-a3' : 's-b3'}" d="M${r1(x + W)} ${r1(y - h + H)}l-${W} ${H}v${h}l${W}-${H}z"/>${h > 100 ? times(Math.floor(h / 46), (i) => `<path class="s-flr" d="M${r1(x - W + 12)} ${r1(y - h + H + 34 + i * 40)}l50 25"/><path class="s-flr" d="M${r1(x + W - 12)} ${r1(y - h + H + 34 + i * 40)}l-50 25"/>`).join('') : ''}</g>`; }));
  return `<path class="s-t2" d="M430 270l520 260-520 260-520-260z"/><path class="s-grow" pathLength="100" d="M20 520L130 330 240 360 380 60 560 130 760 60"/>${out}<g class="s-tip"><circle class="s-ring" cx="760" cy="60" r="16"/><circle class="s-af" cx="760" cy="60" r="16"/></g>`;
}

const SCENES: Record<string, () => string> = { medical, realestate, ecommerce, restaurant, automotive, learning, construction, booking, fleet, business };
/** `close` frames just the subject, for boxes smaller than a full-width hero. */
export function Scene({ product, close }: { product: string; close?: boolean }) {
  const name = SCENES[product] ? product : 'business';
  return <><link rel="stylesheet" href={`/scene/${name}.css`} precedence="scene" /><svg className="scene-art" data-scene={name} viewBox={close ? '0 0 900 760' : '0 0 1440 760'} preserveAspectRatio={close ? 'xMidYMid slice' : 'xMinYMid slice'} aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: SCENES[name]().replace(/>\s+</g, '><') }} /></>;
}
/** A panel in the product's colours with its drawing at the end side: the dashboard greeting and the products on the Codela pages. */
export function SceneBox({ product, className = '', children }: { product: string; className?: string; children: ReactNode }) {
  const c = PRODUCT_THEMES[product as ProductSlug];
  return <div className={`scene-box ${className}`} data-product={product} style={{ '--color-primary': c?.primary, '--color-accent': c?.accent } as CSSProperties}><Scene product={product} close />{children}</div>;
}
