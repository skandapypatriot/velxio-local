/** Client for the local backend (`/api/local/*`). */
const BASE = '/api/local';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), ...(init?.body && !(init.body instanceof Blob) && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j?.detail) detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail);
    } catch { /* not json */ }
    throw new Error(detail);
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

export interface LocalStatus {
  mode: string;
  unlocked: boolean;
  version: string;
  data_dir: string;
  db_path: string;
  projects: number;
  chips: number;
  libraries: number;
  datasheets_cached: number;
  datasheets_total: number;
  adapters: Record<string, { available?: boolean; note?: string; path?: string | null }>;
}

export interface LocalProject {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  visibility: string;
  board_type?: string;
  files_json?: string;
  file_groups_json?: string;
  code?: string;
  components_json?: string;
  wires_json?: string;
  boards_json?: string;
  libraries_json?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DatasheetEntry {
  id: string;
  title: string;
  vendor?: string;
  url: string;
  mirrors?: string[];
  sha256?: string | null;
  component_ids?: string[];
  cached?: boolean;
  size?: number | null;
  fetched_at?: string | null;
  status?: string;
}

export const localService = {
  status: () => req<LocalStatus>('/status'),
  adapters: () => req<Record<string, unknown>>('/adapters'),

  listProjects: () => req<LocalProject[]>('/projects'),
  getProject: (id: string) => req<LocalProject>(`/projects/${id}`),
  createProject: (data: Record<string, unknown>) => req<LocalProject>('/projects', { method: 'POST', body: JSON.stringify(data) }),
  updateProject: (id: string, data: Record<string, unknown>) => req<LocalProject>(`/projects/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteProject: (id: string) => req<{ success: boolean }>(`/projects/${id}`, { method: 'DELETE' }),

  listLibraries: () => req<Array<{ name: string; size?: number; created_at?: string }>>('/libraries/custom'),
  uploadLibrary: (file: File) =>
    fetch(`${BASE}/libraries/custom?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })
      .then(async (r) => { if (!r.ok) throw new Error(await r.text()); return r.json(); }),
  deleteLibrary: (name: string) => req<{ success: boolean }>(`/libraries/custom/${encodeURIComponent(name)}`, { method: 'DELETE' }),

  listChips: () => req<Array<Record<string, unknown>>>('/chips'),
  saveChip: (chip: Record<string, unknown>) => req<Record<string, unknown>>('/chips', { method: 'POST', body: JSON.stringify(chip) }),
  deleteChip: (id: string) => req<{ success: boolean }>(`/chips/${id}`, { method: 'DELETE' }),

  getSettings: () => req<Record<string, unknown>>('/settings'),
  putSettings: (patch: Record<string, unknown>) => req<Record<string, unknown>>('/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  listDatasheets: (q = '', componentId?: string) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (componentId) p.set('component_id', componentId);
    const qs = p.toString();
    return req<DatasheetEntry[]>(`/datasheets${qs ? `?${qs}` : ''}`);
  },
  fetchDatasheet: (id: string, force = false) =>
    req<Record<string, unknown>>(`/datasheets/${id}/fetch${force ? '?force=true' : ''}`, { method: 'POST' }),
  verifyDatasheets: () => req<DatasheetEntry[]>('/datasheets/verify', { method: 'POST' }),
  fetchForComponents: (componentIds: string[]) =>
    req<Record<string, unknown>>('/datasheets/fetch-components', { method: 'POST', body: JSON.stringify({ component_ids: componentIds }) }),
  datasheetFileUrl: (id: string, download = false) => `${BASE}/datasheets/${id}/file${download ? '?download=true' : ''}`,

  aiStatus: () => req<Record<string, unknown>>('/ai/status'),
  aiModels: () => req<{ models: string[] }>('/ai/models'),
  aiChat: (messages: Array<{ role: string; content: string }>, system?: string) =>
    req<{ content: string; model?: string; provider?: string }>('/ai/chat', { method: 'POST', body: JSON.stringify({ messages, system }) }),

  exportBomCsv: (components: unknown[], metadata: Record<string, unknown>) =>
    fetch(`${BASE}/export/bom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ components, metadata, format: 'csv' }),
    }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); return r.text(); }),
};
