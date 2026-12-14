import { MEMBER_PHOTOS } from './photo-manifest.mjs';

/**
 * Member photos for the review. Order of preference: the user's own upload, then the bundled official photo,
 * else none (the caller draws the initial). Photos are turned into data: URLs so that posters saved as PNG and
 * the recorded race contain them (an SVG used as an image cannot load external files).
 */
const PHOTO_DIR = '/assets/members/';
export const PHOTO_SIZE = 400;
const VARIANTS = { '﨑': '崎', '髙': '高', '𠮷': '吉', '邉': '辺', '邊': '辺', '濵': '浜', '濱': '浜', '齋': '斎', '齊': '斉', '惠': '恵', '德': '徳', '瀨': '瀬', '廣': '広', '澤': '沢', '櫻': '桜', '眞': '真', '國': '国' };

/** Same person however the name is written: width, spaces and common kanji variants ignored. */
export function photoKey(name) {
  return Array.from(String(name || '').normalize('NFKC').replace(/[\s​]+/g, ''), char => VARIANTS[char] || char).join('');
}

const OFFICIAL = new Map(Object.entries(MEMBER_PHOTOS).map(([name, file]) => [photoKey(name), PHOTO_DIR + file]));

export function officialPhotoPath(name) {
  return OFFICIAL.get(photoKey(name)) || null;
}

const dataUrlCache = new Map();

function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function fetchDataUrl(path) {
  if (!dataUrlCache.has(path)) {
    const response = await fetch(path, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`photo ${response.status}`);
    dataUrlCache.set(path, await asDataUrl(await response.blob()));
  }
  return dataUrlCache.get(path);
}

function decode(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('photo could not be decoded'));
    image.src = url;
  });
}

async function photoFor(member, style) {
  if (style?.photoOff) return null;
  if (style?.photo) {
    try { return { url: style.photo, image: await decode(style.photo), official: false }; } catch { /* fall back to the official one */ }
  }
  const path = officialPhotoPath(member.name);
  if (!path) return null;
  try {
    const url = await fetchDataUrl(path);
    return { url, image: await decode(url), official: true };
  } catch { return null; }   // missing or offline: the initial is drawn instead
}

/** Load every member's photo before anything is drawn. Sets member.photo (or null). */
export async function attachPhotos(members, styles = {}) {
  await Promise.all(members.map(async member => { member.photo = await photoFor(member, styles[member.id]); }));
}

/**
 * Where to draw the square photo so that it fills a circle of radius r at (cx, cy). Official photos are zoomed a
 * little toward the face, which sits slightly above the middle.
 */
export function photoBox(photo, cx, cy, r) {
  const zoom = photo.official ? 1.2 : 1;
  const focus = photo.official ? 0.47 : 0.5;
  const size = 2 * r * zoom;
  return { x: cx - size / 2, y: cy - size * focus, size };
}

/** Crop a user's picture to a square (anchored toward the top, where faces are) and shrink it. */
export async function squarePhoto(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PHOTO_SIZE;
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) * 0.2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  return canvas.toDataURL('image/jpeg', 0.85);
}
