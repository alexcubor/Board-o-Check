export function rgbOf(h, s, v) {
  const chroma = v * s;
  const part = (n) => {
    const k = (n + h / 60) % 6;
    return v - chroma * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [part(5), part(3), part(1)];
}

export function hsvOf(r, g, b) {
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const range = high - low;
  var hue = 0;
  if (range > 0) {
    if (high === r) hue = 60 * (((g - b) / range) % 6);
    else if (high === g) hue = 60 * ((b - r) / range + 2);
    else hue = 60 * ((r - g) / range + 4);
  }
  if (hue < 0) hue += 360;
  return [hue, high > 0 ? range / high : 0, high];
}

const channel = (value) => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0');

export function hexOf(rgb) {
  const base = `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}`;
  return rgb.length > 3 && rgb[3] < 1 ? `${base}${channel(rgb[3])}` : base;
}

export function rgbFrom(hex) {
  if (typeof hex !== 'string') return null;
  const digits = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(digits)) return null;
  const bits = Number.parseInt(digits, 16);
  if (digits.length === 6) {
    return [((bits >> 16) & 255) / 255, ((bits >> 8) & 255) / 255, (bits & 255) / 255, 1];
  }
  return [((bits >>> 24) & 255) / 255, ((bits >>> 16) & 255) / 255, ((bits >>> 8) & 255) / 255, (bits & 255) / 255];
}

export function cssOf(hsv) {
  return hexOf(rgbOf(hsv[0], hsv[1], hsv[2]));
}

export function svCss(hsv) {
  return [
    'linear-gradient(to top, #000000, rgba(0, 0, 0, 0))',
    'linear-gradient(to right, #ffffff, rgba(255, 255, 255, 0))',
    cssOf([hsv[0], 1, 1]),
  ].join(', ');
}

export function hueCss() {
  const stops = [];
  for (let hue = 0; hue <= 360; hue += 60) stops.push(cssOf([hue, 1, 1]));
  return `linear-gradient(to right, ${stops.join(', ')})`;
}
