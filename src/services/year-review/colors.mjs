/**
 * Representative colours. Within one review no two members share a default: each starts at a palette position
 * decided by a hash of their id and takes the first free colour that is also clearly different from those already
 * given out (members are served in ranking order, so the leaders get the strongest contrast).
 * A colour the user picked always wins and is never changed, even if two picks collide.
 */
export const REVIEW_PALETTE = Object.freeze([
  '#ff4f9a', '#2f7bff', '#ffa000', '#14b8a6', '#8b5cf6', '#ef4444', '#22a447', '#e056fd',
  '#00a6ff', '#c2410c', '#a3a000', '#5b5bd6', '#ff7a59', '#0f766e', '#be185d', '#7cb518',
  '#9a6b3f', '#64748b', '#d97706', '#4338ca', '#059669', '#a21caf', '#0369a1', '#f43f5e',
]);
// Progressively looser "how different must it be"; the last step only requires not identical.
const DISTANCES = [170, 125, 80, 1];

function hashText(text) {
  let hash = 0x811c9dc5;
  for (const char of String(text)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));

/** Perceptual-ish RGB distance ("redmean"). */
export function colorDistance(a, b) {
  const [r1, g1, b1] = channels(a);
  const [r2, g2, b2] = channels(b);
  const mean = (r1 + r2) / 2;
  return Math.sqrt((2 + mean / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - mean) / 256) * (b1 - b2) ** 2);
}

/** Beyond the palette: spread further hues by the golden angle. */
function extraColor(n) {
  const hue = (n * 137.508) % 360;
  const lightness = 0.38 + (n % 3) * 0.1;
  const channel = offset => {
    const k = (offset + hue / 30) % 12;
    const value = lightness - 0.65 * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** Set `color` on every member (given in ranking order). `styles[id].color` is the user's own choice. */
export function assignColors(members, styles = {}) {
  const used = members.map(member => styles[member.id]?.color).filter(Boolean).map(color => color.toLowerCase());
  let extra = 0;
  for (const member of members) {
    if (styles[member.id]?.color) { member.color = styles[member.id].color; continue; }
    const start = hashText(member.id) % REVIEW_PALETTE.length;
    const rotated = REVIEW_PALETTE.map((_, i) => REVIEW_PALETTE[(start + i) % REVIEW_PALETTE.length]);
    let color;
    for (const distance of DISTANCES) {
      color = rotated.find(candidate => used.every(other => colorDistance(candidate, other) >= distance));
      if (color) break;
    }
    while (!color) {
      const candidate = extraColor(++extra);
      if (!used.includes(candidate)) color = candidate;
    }
    member.color = color;
    used.push(color);
  }
  return members;
}
