/** Client-side exports for the local build: BOM CSV and schematic SVG/PNG. */
import type { ComponentMetadata } from '../types/component-metadata';

interface BomPart {
  metadataId?: string;
  id?: string;
  properties?: Record<string, unknown>;
}

export function componentsToBomCsv(components: BomPart[], metadata: Record<string, ComponentMetadata> = {}): string {
  const counts = new Map<string, { qty: number; name: string; category: string; id: string }>();
  for (const c of components ?? []) {
    const mid = String(c.metadataId ?? c.id ?? 'unknown');
    const meta = metadata[mid];
    const cur = counts.get(mid);
    if (cur) cur.qty++;
    else counts.set(mid, { qty: 1, id: mid, name: meta?.name ?? mid, category: meta?.category ?? '' });
  }
  const lines = ['Reference,Component ID,Name,Category,Quantity'];
  Array.from(counts.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((r, i) => {
      const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
      lines.push(`${i + 1},${esc(r.id)},${esc(r.name)},${esc(r.category)},${r.qty}`);
    });
  return lines.join('\n') + '\n';
}

interface SchematicPart {
  id: string;
  x?: number;
  y?: number;
  metadataId?: string;
  properties?: Record<string, unknown>;
}
interface SchematicWire {
  id?: string;
  start?: { x: number; y: number; componentId?: string; pinName?: string };
  end?: { x: number; y: number; componentId?: string; pinName?: string };
  points?: Array<{ x: number; y: number }>;
}

export function buildSchematicSvg(parts: SchematicPart[], wires: SchematicWire[], width = 1200, height = 800): string {
  let maxX = width;
  let maxY = height;
  const all = [...parts, ...wires.flatMap((w) => [w.start, w.end, ...(w.points ?? [])])];
  for (const a of all) {
    if (a && typeof a.x === 'number' && typeof a.y === 'number') {
      maxX = Math.max(maxX, a.x + 160);
      maxY = Math.max(maxY, a.y + 160);
    }
  }
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const wireEls = wires.map((w) => {
    const pts = w.points?.length ? w.points : [w.start, w.end].filter(Boolean);
    if (pts.length < 2) return '';
    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p?.x ?? 0) + 30},${(p?.y ?? 0) + 30}`).join(' ');
    return `<path d="${path}" fill="none" stroke="#2f9e6e" stroke-width="2"/>`;
  }).join('');
  const partEls = parts.map((p) => {
    const x = (p.x ?? 0) + 30;
    const y = (p.y ?? 0) + 30;
    return `<g><rect x="${x}" y="${y}" width="70" height="44" rx="5" fill="#1b2330" stroke="#4f6a86"/>` +
      `<text x="${x + 35}" y="${y + 26}" text-anchor="middle" font-family="monospace" font-size="9" fill="#e8eef5">${esc((p.metadataId ?? p.id).slice(0, 12))}</text></g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${maxX}" height="${maxY}" viewBox="0 0 ${maxX} ${maxY}">` +
    `<rect width="100%" height="100%" fill="#0e141c"/>${wireEls}${partEls}</svg>`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 0);
}

export function downloadSchematicSvg(parts: SchematicPart[], wires: SchematicWire[], name = 'schematic'): void {
  downloadBlob(new Blob([buildSchematicSvg(parts, wires)], { type: 'image/svg+xml' }), `${name}.svg`);
}

export function downloadSchematicPng(parts: SchematicPart[], wires: SchematicWire[], name = 'schematic'): Promise<void> {
  return new Promise((resolve, reject) => {
    const svg = buildSchematicSvg(parts, wires);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width || 1200;
      canvas.height = img.height || 800;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('canvas 2d unavailable'));
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('PNG encode failed'));
        downloadBlob(blob, `${name}.png`);
        resolve();
      }, 'image/png');
    };
    img.onerror = () => reject(new Error('SVG rasterisation failed'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}
