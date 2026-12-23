/**
 * Custom elements for unlock-build components and boards.
 * `velxio-local-<partId>` renders the original picker artwork with real
 * connectable pins derived from the part's pin list; `velxio-local-board-<id>`
 * renders a partner board with a generic header.
 */

export interface LocalPin {
  name: string;
  x: number;
  y: number;
  number: number;
  signals: Array<{ type: string; signal: string }>;
}

export function powerSignal(name: string): Array<{ type: string; signal: string }> {
  const n = name.toUpperCase();
  if (n === 'GND' || n === 'G' || n === 'AGND' || n === 'DGND' || n === 'VSS') {
    return [{ type: 'power', signal: 'GND' }];
  }
  if (['VCC', 'VDD', '5V', '3V3', '3.3V', 'VIN', 'VREF', 'VBUS', 'V+'].includes(n)) {
    return [{ type: 'power', signal: 'VCC' }];
  }
  return [];
}

export function layoutPins(pins: string[], width: number, startY = 12, pitch = 14): LocalPin[] {
  const out: LocalPin[] = [];
  const half = Math.ceil(pins.length / 2);
  pins.forEach((name, i) => {
    const left = i % 2 === 0;
    const row = left ? Math.floor(i / 2) : i - half;
    out.push({
      name,
      x: left ? 4 : width - 4,
      y: startY + row * pitch,
      number: i + 1,
      signals: powerSignal(name),
    });
  });
  return out;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function defineLocalPartElement(id: string, label: string, pins: string[], artworkSvg: string): void {
  const tag = `velxio-local-${id}`;
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;
  const rows = Math.ceil(pins.length / 2);
  const W = 104;
  const H = Math.max(64, rows * 14 + 20);
  const pinInfo = layoutPins(pins, W);
  class LocalPartElement extends HTMLElement {
    readonly pinInfo = pinInfo;
    constructor() {
      super();
      const pinLabels = pinInfo
        .map((p) => {
          const anchor = p.x < W / 2 ? 'start' : 'end';
          const tx = p.x < W / 2 ? p.x + 7 : p.x - 7;
          return `<text x="${tx}" y="${p.y + 2.2}" text-anchor="${anchor}" class="pl">${esc(p.name)}</text>
            <circle cx="${p.x}" cy="${p.y}" r="2.4" fill="#d9a441" stroke="#5a4210" stroke-width="0.5"/>`;
        })
        .join('');
      this.attachShadow({ mode: 'open' }).innerHTML = `
        <style>
          :host { display: inline-block; line-height: 0; }
          svg { display: block; overflow: visible; }
          .pl { font: 600 5px monospace; fill: #cfd6de; pointer-events: none; }
          .lbl { font: 700 6px sans-serif; fill: #e8eef5; text-anchor: middle; pointer-events: none; }
        </style>
        <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
          <rect x="10" y="4" width="${W - 20}" height="${H - 8}" rx="4" fill="#1b2330" stroke="#3a4658" stroke-width="0.8"/>
          <g transform="translate(${(W - 44) / 2}, ${Math.max(8, (H - 44) / 2 - 6)}) scale(0.69)">${artworkSvg}</g>
          <text class="lbl" x="${W / 2}" y="${H - 6}">${esc(label.slice(0, 18))}</text>
          ${pinLabels}
        </svg>`;
    }
  }
  customElements.define(tag, LocalPartElement);
}

export function defineLocalBoardElement(id: string, label: string, pins: string[], artworkSvg: string): void {
  const tag = `velxio-local-board-${id}`;
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;
  const rows = Math.ceil(pins.length / 2);
  const W = 150;
  const H = Math.max(90, rows * 12 + 26);
  const pinInfo = layoutPins(pins, W, 14, 12);
  class LocalBoardElement extends HTMLElement {
    readonly pinInfo = pinInfo;
    constructor() {
      super();
      const pinLabels = pinInfo
        .map((p) => {
          const tx = p.x < W / 2 ? p.x + 6 : p.x - 6;
          const anchor = p.x < W / 2 ? 'start' : 'end';
          return `<text x="${tx}" y="${p.y + 2}" text-anchor="${anchor}" class="pl">${esc(p.name)}</text>
            <circle cx="${p.x}" cy="${p.y}" r="2" fill="#d9a441" stroke="#5a4210" stroke-width="0.4"/>`;
        })
        .join('');
      this.attachShadow({ mode: 'open' }).innerHTML = `
        <style>
          :host { display: inline-block; line-height: 0; }
          svg { display: block; overflow: visible; }
          .pl { font: 600 4.5px monospace; fill: #cfd6de; pointer-events: none; }
          .lbl { font: 700 7px sans-serif; fill: #f0f4f8; text-anchor: middle; pointer-events: none; }
        </style>
        <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
          <rect x="10" y="4" width="${W - 20}" height="${H - 8}" rx="5" fill="#101820" stroke="#3fa36b" stroke-width="1"/>
          <g transform="translate(${(W - 80) / 2}, ${(H - 64) / 2 + 2}) scale(1.25)">${artworkSvg}</g>
          <text class="lbl" x="${W / 2}" y="${H - 6}">${esc(label.slice(0, 26))}</text>
          ${pinLabels}
        </svg>`;
    }
  }
  customElements.define(tag, LocalBoardElement);
}
