import { hsvOf, hexOf, rgbOf, rgbFrom, cssOf, svCss, hueCss } from './color.js';

const span = (parent, className) => {
  const node = document.createElement('span');
  node.className = className;
  parent.append(node);
  return node;
};

const between = (value, low, high) => Math.min(high, Math.max(low, value));

export function createPicker({ activeGet, activeSet, onBegin, onEnd, onChange, header, body, footer, showArea = true, showHex = true }) {
  const root = document.createElement('div');
  root.className = 'picker';
  root.hidden = true;

  const area = document.createElement('div');
  area.className = 'picker-area';
  area.tabIndex = 0;
  area.setAttribute('role', 'slider');
  area.setAttribute('aria-label', 'Saturation and value');
  const dot = span(area, 'picker-dot');

  const hue = document.createElement('div');
  hue.className = 'picker-hue';
  hue.tabIndex = 0;
  hue.setAttribute('role', 'slider');
  hue.setAttribute('aria-label', 'Hue');
  hue.style.backgroundImage = hueCss();
  const knob = span(hue, 'picker-knob');

  const alpha = document.createElement('div');
  alpha.className = 'picker-alpha';
  alpha.tabIndex = 0;
  alpha.setAttribute('role', 'slider');
  alpha.setAttribute('aria-label', 'Opacity');
  const alphaKnob = span(alpha, 'picker-knob');

  const drop = document.createElement('button');
  drop.type = 'button';
  drop.className = 'picker-drop';
  drop.title = 'Pick a colour from the screen';
  drop.setAttribute('aria-label', 'Pick a colour from the screen');
  drop.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M16.9998 9.82842L8.96354 17.8648C8.68434 18.144 8.32874 18.3343 7.94155 18.4118L7.7181 18.4565M16.9998 9.82842L19.7926 7.03559C20.1832 6.64507 20.1832 6.0119 19.7926 5.62138L18.3784 4.20716C17.9879 3.81664 17.3547 3.81664 16.9642 4.20716L14.1714 6.99999M16.9998 9.82842L14.1714 6.99999M16.9998 9.82842L18.9998 11.8284M14.1714 6.99999L6.1351 15.0364C5.85591 15.3156 5.6656 15.6712 5.58816 16.0584L5.53014 16.3485M14.1714 6.99999L12.1715 5.00006M5.53014 16.3485L5.35337 17.2323L4.99981 19.0001L7.7181 18.4565M5.53014 16.3485L7.7181 18.4565" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const bars = document.createElement('div');
  bars.className = 'picker-bars';
  bars.append(drop, hue, document.createElement('span'), alpha);

  const hex = document.createElement('input');
  Object.assign(hex, { type: 'text', spellcheck: false, autocomplete: 'off', className: 'picker-hex' });
  hex.setAttribute('aria-label', 'Hex code');
  const hexRow = document.createElement('div');
  hexRow.className = 'picker-hex-row';
  const hash = span(hexRow, 'picker-hash');
  hash.textContent = '#';
  hexRow.append(hex);

  root.append(...[header, body, showArea ? area : null, bars, footer, showHex ? hexRow : null].filter(Boolean));
  document.body.append(root);

  const frame = new AbortController();
  let hsv = [0, 0, 1];
  let opacity = 1;
  let anchor = null;
  let gesture = false;
  let skip = false;
  let picking = false;
  let sampling = false;

  const value = () => hexOf([...rgbOf(hsv[0], hsv[1], hsv[2]), opacity]);

  const pull = () => {
    const rgba = rgbFrom(activeGet());
    if (!rgba) return hsv;
    opacity = rgba[3];
    if (cssOf(hsv) === hexOf(rgba)) return hsv;
    const next = hsvOf(rgba[0], rgba[1], rgba[2]);
    if (next[1] === 0 || next[2] === 0) next[0] = hsv[0];
    hsv = next;
    return hsv;
  };

  const paint = () => {
    area.style.background = svCss(hsv);
    dot.style.left = `${hsv[1] * 100}%`;
    dot.style.top = `${(1 - hsv[2]) * 100}%`;
    area.setAttribute('aria-valuetext', `${Math.round(hsv[1] * 100)}% / ${Math.round(hsv[2] * 100)}%`);
    knob.style.left = `${(hsv[0] / 360) * 100}%`;
    hue.setAttribute('aria-valuetext', `${Math.round(hsv[0])}\u00b0`);
    alpha.style.backgroundImage = `linear-gradient(to right, ${hexOf([...rgbOf(hsv[0], hsv[1], hsv[2]), 0])}, ${cssOf(hsv)}), var(--checker)`;
    alphaKnob.style.left = `${opacity * 100}%`;
    alpha.setAttribute('aria-valuetext', `${Math.round(opacity * 100)}%`);
    if (document.activeElement !== hex) hex.value = value().slice(1).toUpperCase();
  };

  const commit = () => {
    activeSet(value());
    onChange?.();
    paint();
  };

  const begin = () => {
    if (gesture) return;
    gesture = true;
    onBegin?.();
  };
  const finish = () => {
    if (!gesture) return;
    gesture = false;
    onEnd?.();
  };

  const follow = (element, move) => {
    element.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      begin();
      move(event);
      const id = event.pointerId;
      const shift = (moveEvent) => {
        if (moveEvent.pointerId === id) move(moveEvent);
      };
      const done = () => {
        window.removeEventListener('pointermove', shift);
        window.removeEventListener('pointerup', done);
        window.removeEventListener('pointercancel', done);
        window.removeEventListener('blur', done);
        element.removeEventListener('lostpointercapture', done);
        finish();
      };
      try { element.setPointerCapture(id); } catch (error) {}
      window.addEventListener('pointermove', shift);
      window.addEventListener('pointerup', done);
      window.addEventListener('pointercancel', done);
      window.addEventListener('blur', done);
      element.addEventListener('lostpointercapture', done);
    });
  };

  follow(area, (event) => {
    const box = area.getBoundingClientRect();
    hsv[1] = between((event.clientX - box.left) / Math.max(box.width, 1), 0, 1);
    hsv[2] = 1 - between((event.clientY - box.top) / Math.max(box.height, 1), 0, 1);
    commit();
  });

  follow(hue, (event) => {
    const box = hue.getBoundingClientRect();
    hsv[0] = between((event.clientX - box.left) / Math.max(box.width, 1), 0, 1) * 360;
    commit();
  });

  follow(alpha, (event) => {
    const box = alpha.getBoundingClientRect();
    opacity = between((event.clientX - box.left) / Math.max(box.width, 1), 0, 1);
    commit();
  });

  area.addEventListener('keydown', (event) => {
    const across = event.key === 'ArrowLeft' ? -1 : (event.key === 'ArrowRight' ? 1 : 0);
    const down = event.key === 'ArrowDown' ? -1 : (event.key === 'ArrowUp' ? 1 : 0);
    if (!across && !down) return;
    event.preventDefault();
    begin();
    if (across) hsv[1] = between(hsv[1] + across * 0.02, 0, 1);
    if (down) hsv[2] = between(hsv[2] + down * 0.02, 0, 1);
    commit();
    finish();
  });

  hue.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' ? -1 : (event.key === 'ArrowRight' ? 1 : 0);
    if (!step) return;
    event.preventDefault();
    begin();
    hsv[0] = (hsv[0] + step * 4 + 360) % 360;
    commit();
    finish();
  });

  alpha.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' ? -1 : (event.key === 'ArrowRight' ? 1 : 0);
    if (!step) return;
    event.preventDefault();
    begin();
    opacity = between(opacity + step * (event.shiftKey ? 0.1 : 0.01), 0, 1);
    commit();
    finish();
  });

  const accept = () => {
    const rgba = rgbFrom(hex.value);
    if (!rgba) return false;
    opacity = rgba[3];
    const next = hsvOf(rgba[0], rgba[1], rgba[2]);
    hsv = [next[1] > 0 && next[2] > 0 ? next[0] : hsv[0], next[1], next[2]];
    return true;
  };

  hex.addEventListener('focus', () => {
    hex.select();
    begin();
  });
  hex.addEventListener('input', () => hex.setCustomValidity(''));
  hex.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      hex.blur();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    skip = true;
    hex.blur();
  });
  hex.addEventListener('blur', () => {
    if (!skip && accept()) commit();
    skip = false;
    hex.setCustomValidity('');
    finish();
    paint();
  });

  const cssColor = (text) => {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(text || '');
    if (!match) return null;
    const alpha = match[4] == null ? 1 : Number(match[4]);
    if (!(alpha > 0.01)) return null;
    return hexOf([Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255, alpha]);
  };
  const colorAt = (x, y) => {
    for (const el of document.elementsFromPoint(x, y)) {
      if (!(el instanceof HTMLCanvasElement) || root.contains(el)) continue;
      const rect = el.getBoundingClientRect();
      const probe = document.createElement('canvas');
      probe.width = 1;
      probe.height = 1;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      try {
        ctx.drawImage(el, (x - rect.left) * (el.width / Math.max(rect.width, 1)), (y - rect.top) * (el.height / Math.max(rect.height, 1)), 1, 1, 0, 0, 1, 1);
        const px = ctx.getImageData(0, 0, 1, 1).data;
        if (px[3] > 4) return hexOf([px[0] / 255, px[1] / 255, px[2] / 255, px[3] / 255]);
      } catch {}
    }
    for (const el of document.elementsFromPoint(x, y)) {
      if (root.contains(el)) continue;
      const found = cssColor(getComputedStyle(el).backgroundColor);
      if (found) return found;
    }
    return null;
  };
  const applyHex = (hex) => {
    const rgba = rgbFrom(hex);
    if (!rgba) return;
    const next = hsvOf(rgba[0], rgba[1], rgba[2]);
    hsv = [next[1] > 0 && next[2] > 0 ? next[0] : hsv[0], next[1], next[2]];
    if (String(hex).replace('#', '').length === 8) opacity = rgba[3];
    onBegin?.();
    commit();
    onEnd?.();
  };
  const sampleClick = () => new Promise((resolve) => {
    sampling = true;
    root.hidden = true;
    const cursor = document.body.style.cursor;
    document.body.style.cursor = 'crosshair';
    const done = (hex) => {
      sampling = false;
      document.body.style.cursor = cursor;
      window.removeEventListener('pointerdown', take, true);
      window.removeEventListener('keydown', cancel, true);
      if (anchor) open(anchor);
      resolve(hex);
    };
    const take = (event) => {
      event.preventDefault();
      event.stopPropagation();
      done(colorAt(event.clientX, event.clientY));
    };
    const cancel = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      done(null);
    };
    window.addEventListener('pointerdown', take, true);
    window.addEventListener('keydown', cancel, true);
  });
  const sampleNative = () => new Promise((resolve) => {
    const handler = window.webkit?.messageHandlers?.sample;
    if (!handler) { resolve(null); return; }
    const timer = setTimeout(() => { window.__engineSample = null; resolve(null); }, 120000);
    window.__engineSample = (hex) => {
      clearTimeout(timer);
      window.__engineSample = null;
      resolve(hex || null);
    };
    try { handler.postMessage({}); }
    catch { clearTimeout(timer); window.__engineSample = null; resolve(null); }
  });
  const pick = async () => {
    picking = true;
    try {
      let hex = null;
      if (typeof window.EyeDropper === 'function') hex = (await new window.EyeDropper().open()).sRGBHex;
      else if (window.webkit?.messageHandlers?.sample) hex = await sampleNative();
      else hex = await sampleClick();
      if (hex) applyHex(hex);
    } catch (error) {
      if (error?.name !== 'AbortError') console.error(error);
    } finally {
      picking = false;
    }
  };
  drop.addEventListener('click', pick);

  const place = () => {
    const box = root.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    let left = at.right + 6;
    if (left + box.width > innerWidth - 4) left = at.left - box.width - 6;
    if (left < 4) left = Math.max(4, innerWidth - box.width - 4);
    let top = at.top;
    if (top + box.height > innerHeight - 4) top = innerHeight - box.height - 4;
    root.style.left = `${left}px`;
    root.style.top = `${Math.max(4, top)}px`;
  };

  const open = (element) => {
    anchor = element;
    root.hidden = false;
    root.style.left = '0px';
    root.style.top = '0px';
    pull();
    paint();
    place();
  };

  const close = () => {
    if (root.hidden) return;
    if (document.activeElement === hex) hex.blur();
    root.hidden = true;
    finish();
    anchor = null;
  };

  document.addEventListener('keydown', (event) => {
    if (root.hidden) return;
    if (!(event.metaKey || event.ctrlKey) || String(event.key).toLowerCase() !== 'z') return;
    requestAnimationFrame(() => {
      if (root.hidden) return;
      pull();
      paint();
    });
  }, { signal: frame.signal });
  document.addEventListener('pointerdown', (event) => {
    if (sampling || root.hidden) return;
    if (root.contains(event.target) || anchor?.contains(event.target)) return;
    if (event.target instanceof Element && event.target.closest('.menu')) return;
    close();
  }, { capture: true, signal: frame.signal });
  window.addEventListener('keydown', (event) => {
    if (root.hidden || event.key !== 'Escape') return;
    if (event.target instanceof Element && event.target.closest('.menu')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, { capture: true, signal: frame.signal });
  window.addEventListener('resize', close, { signal: frame.signal });
  window.addEventListener('blur', () => { if (!picking) close(); }, { signal: frame.signal });
  document.addEventListener('scroll', close, { capture: true, signal: frame.signal });

  const api = {
    close,
    toggle: (element) => {
      if (root.hidden) open(element);
      else close();
    },
    sync: () => {
      area.hidden = typeof showArea === "function" ? !showArea() : !showArea;
      hexRow.hidden = typeof showHex === "function" ? !showHex() : !showHex;
      pull();
      paint();
    },
    destroy: () => {
      close();
      frame.abort();
      root.remove();
    },
  };
  return api;
}
