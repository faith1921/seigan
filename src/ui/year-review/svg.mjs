import { photoBox } from './photos.mjs';

/** Tiny SVG poster toolkit. Only presentation attributes are used, so a serialized poster renders identically to PNG. */
export const WIDTH = 1080;
export const HEIGHT = 1920;
export const FONT = 'system-ui, -apple-system, "Noto Sans TC", "Noto Sans JP", "PingFang TC", "Hiragino Sans", sans-serif';
const NS = 'http://www.w3.org/2000/svg';

export const fmt = value => Number(value || 0).toLocaleString('ja-JP');
export const shortDate = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

export function node(tag, attributes = {}, ...children) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) if (value !== undefined && value !== null) element.setAttribute(key, String(value));
  for (const child of children.flat()) if (child) element.append(child);
  return element;
}

/** Rough rendered width: CJK glyphs are about 1em, bold digits 0.72em, other Latin about 0.62em. */
export function textWidth(value, size) {
  let width = 0;
  for (const char of String(value)) width += char.codePointAt(0) > 0x2e7f ? size : size * (/[0-9%]/.test(char) ? 0.72 : 0.62);
  return width;
}

/** Break a string into lines no wider than `max` at `size`; a name longer than the box wraps instead of being cut. */
export function wrapLines(value, max, size = 40) {
  const lines = [];
  let line = '';
  for (const char of Array.from(String(value))) {
    if (line && textWidth(line + char, size) > max) { lines.push(line); line = ''; }
    line += char;
  }
  if (line) lines.push(line);
  return lines;
}

/** Smallest body text on a poster: 40 of 1080 units is about 14.4px on a 390px-wide phone. */
export const MIN_TEXT = 40;

/**
 * Centred (by default) text that fits `max` by shrinking, but never below MIN_TEXT: anything still too long is cut
 * with "…". `minor` marks intentionally compact text: avatar initials, wrapped month labels, and the photo credit.
 */
export function text(value, x, y, { size = 48, weight = 700, fill = '#fff', anchor = 'middle', max = 960, opacity, minor = false } = {}) {
  const wanted = minor ? size : Math.max(size, MIN_TEXT);
  let content = String(value);
  const width = textWidth(content, wanted);
  let fitted = width > max ? Math.floor(wanted * max / width) : wanted;
  if (!minor && fitted < MIN_TEXT) {
    fitted = MIN_TEXT;
    const chars = Array.from(content);
    while (chars.length > 1 && textWidth(`${chars.join('')}…`, fitted) > max) chars.pop();
    content = `${chars.join('')}…`;
  }
  const element = node('text', { x, y, 'font-size': fitted, 'font-weight': weight, fill, 'text-anchor': anchor, opacity });
  if (minor) element.dataset.minor = 'true';
  element.textContent = content;
  return element;
}

/** A number that rolls up on entry; the final text is kept for export and reduced motion. */
export function counter(value, x, y, options = {}) {
  const { prefix = '', suffix = '' } = options;
  const final = `${prefix}${fmt(value)}${suffix}`;
  const element = text(final, x, y, options);
  element.dataset.count = String(value);
  element.dataset.prefix = prefix;
  element.dataset.suffix = suffix;
  element.dataset.final = final;
  return element;
}

/** Wrapper that floats in after `order` steps. It carries no transform attribute so CSS can animate it. */
export function reveal(order, ...children) {
  const group = node('g', { class: 'yr-in' }, ...children);
  group.style.animationDelay = `${Math.min(order * 70, 600)}ms`;   // everything is settled within 1.2 s
  return group;
}

export function card(x, y, width, height, { fill = '#ffffff', opacity = 0.12, radius = 36, stroke } = {}) {
  return node('rect', { x, y, width, height, rx: radius, fill, 'fill-opacity': opacity, stroke, 'stroke-width': stroke ? 4 : undefined });
}

let clipSequence = 0;

/** The member's photo in a ring of their colour; without a photo, their initial on that colour. */
export function avatar(member, cx, cy, radius) {
  const ring = Math.max(4, radius * 0.11);
  if (!member.photo) {
    return node('g', {},
      node('circle', { cx, cy, r: radius, fill: member.color, stroke: '#fff', 'stroke-width': Math.max(3, radius * 0.07) }),
      text(member.initial, cx, cy + radius * 0.36, { size: Math.round(radius), weight: 850, fill: '#fff', minor: true }));
  }
  const id = `yr-clip-${++clipSequence}`;
  const box = photoBox(member.photo, cx, cy, radius);
  const image = node('image', { href: member.photo.url, x: box.x, y: box.y, width: box.size, height: box.size, 'clip-path': `url(#${id})` });
  if (member.photo.official) image.dataset.official = 'true';
  return node('g', {},
    node('clipPath', { id }, node('circle', { cx, cy, r: radius })),
    node('circle', { cx, cy, r: radius, fill: '#fff' }),
    image,
    node('circle', { cx, cy, r: radius, fill: 'none', stroke: member.color, 'stroke-width': ring }));
}

/** Starry pink poster background; star positions are deterministic so exports match the screen. */
export function poster(id, label, { height = HEIGHT } = {}) {
  const svg = node('svg', { viewBox: `0 0 ${WIDTH} ${height}`, width: WIDTH, height, 'font-family': FONT, role: 'img', 'aria-label': label });
  svg.append(node('defs', {},
    node('linearGradient', { id: `bg-${id}`, x1: 0, y1: 0, x2: 0.35, y2: 1 },
      node('stop', { offset: 0, 'stop-color': '#2a1240' }),
      node('stop', { offset: 0.55, 'stop-color': '#7a2461' }),
      node('stop', { offset: 1, 'stop-color': '#e0548c' }))));
  svg.append(node('rect', { width: WIDTH, height: HEIGHT, fill: `url(#bg-${id})` }));
  let seed = 41;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 90; i += 1) {
    const x = Math.round(random() * WIDTH);
    const y = Math.round(random() * height);
    const r = 1.5 + random() * 3.5;
    svg.append(node('circle', { cx: x, cy: y, r: r.toFixed(1), fill: i % 4 ? '#ffd5e4' : '#fff', opacity: (0.25 + random() * 0.5).toFixed(2) }));
  }
  return svg;
}
