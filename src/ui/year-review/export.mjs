import { WIDTH, HEIGHT } from './svg.mjs';
import { say } from '../../services/year-review/wording.mjs';

/** PNG export and file delivery. Everything stays in the browser; the SVG goes through a data: URL (CSP img-src). */
export async function svgToPngBlob(svg) {
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  for (const element of clone.querySelectorAll('[data-final]')) element.textContent = element.dataset.final;
  const source = new XMLSerializer().serializeToString(clone);
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error(say('player.imageFailed')));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  });
  const box = svg.viewBox?.baseVal;
  const width = Math.round(box?.width || Number(svg.getAttribute('width')) || WIDTH);
  const height = Math.round(box?.height || Number(svg.getAttribute('height')) || HEIGHT);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return canvasToBlob(canvas);
}

export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error(say('player.imageFailed')))), 'image/png'));
}

/** Phones get the share sheet (so "save to Photos" works); everything else downloads. */
export async function deliverFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return 'shared'; }
    catch (error) { if (error?.name === 'AbortError') return 'cancelled'; /* otherwise fall back to download */ }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'downloaded';
}
