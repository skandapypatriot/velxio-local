/**
 * Floating local panel (VITE_LOCAL_BUILD only): projects, datasheets,
 * libraries, chips, AI (BYOK/Ollama), exports, adapters and status.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { localService, type DatasheetEntry, type LocalProject, type LocalStatus, type PioImportResult } from '../services/localService';
import { buildVlxPayload } from '../utils/vlxFile';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { useProjectStore } from '../store/useProjectStore';
import { componentsToBomCsv, downloadBlob, downloadSchematicPng, downloadSchematicSvg } from '../utils/localExports';
import registry from '../services/ComponentRegistry';

type Tab = 'status' | 'projects' | 'datasheets' | 'libraries' | 'chips' | 'ai' | 'exports';

const box: React.CSSProperties = { position: 'fixed', zIndex: 9999, fontFamily: 'system-ui, sans-serif', color: '#e6edf3' };

function payloadToProjectFields(payload: ReturnType<typeof buildVlxPayload>) {
  const files = Object.values(payload.fileGroups).flat();
  return {
    file_groups_json: JSON.stringify(payload.fileGroups),
    files_json: JSON.stringify(files),
    components_json: JSON.stringify(payload.components),
    wires_json: JSON.stringify(payload.wires),
    boards_json: JSON.stringify(payload.boards),
    code: files[0]?.content ?? '',
  };
}

function loadLocalProjectIntoCanvas(proj: LocalProject) {
  const safe = <T,>(raw: string | undefined, fallback: T): T => {
    try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
  };
  const boards = safe<Array<Record<string, unknown>>>(proj.boards_json, []);
  let fileGroups = safe<Record<string, Array<{ name: string; content: string }>>>(proj.file_groups_json, {});
  const components = safe<unknown[]>(proj.components_json, []);
  const wires = safe<unknown[]>(proj.wires_json, []);
  const files = safe<Array<{ name: string; content: string }>>(proj.files_json, []);
  if (!Object.keys(fileGroups).length && files.length) {
    const gid = String(boards[0]?.activeFileGroupId ?? 'group-board');
    fileGroups = { [gid]: files };
  }
  const activeBoardId = boards[0]?.id ? String(boards[0].id) : null;
  const sim = useSimulatorStore.getState() as unknown as {
    loadProjectState: (s: Record<string, unknown>) => void;
  };
  const projectStore = useProjectStore.getState();
  projectStore.clearCurrentProject?.();
  if (typeof sim.loadProjectState === 'function') {
    sim.loadProjectState({ boards, fileGroups, components, wires, activeBoardId });
  }
  // Mark this local project as the current project so compile requests carry
  // its id. The backend then builds the linked PlatformIO folder on disk
  // (VS Code edits included) instead of the editor copy.
  projectStore.setCurrentProject?.({
    id: proj.id,
    slug: proj.slug,
    ownerUsername: 'local',
    isPublic: false,
    visibility: 'private',
    localId: proj.id,
    name: proj.name,
  } as never);
}

export function LocalPanel() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('status');
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<LocalProject[]>([]);
  const [projectName, setProjectName] = useState('');
  const [docs, setDocs] = useState<DatasheetEntry[]>([]);
  const [docQuery, setDocQuery] = useState('');
  const [libs, setLibs] = useState<Array<{ name: string; size?: number }>>([]);
  const [chips, setChips] = useState<Array<Record<string, unknown>>>([]);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [models, setModels] = useState<string[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLog, setChatLog] = useState<Array<{ role: string; content: string }>>([]);
  const [pioPath, setPioPath] = useState('');
  const [pioEnv, setPioEnv] = useState('');
  const [pioResult, setPioResult] = useState<PioImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pioZipRef = useRef<HTMLInputElement>(null);

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const refreshStatus = useCallback(() => guard(async () => setStatus(await localService.status())), [guard]);
  const refreshProjects = useCallback(() => guard(async () => setProjects(await localService.listProjects())), [guard]);
  const refreshDocs = useCallback((q = docQuery) => guard(async () => setDocs(await localService.listDatasheets(q))), [guard, docQuery]);
  const refreshLibs = useCallback(() => guard(async () => setLibs(await localService.listLibraries())), [guard]);
  const refreshChips = useCallback(() => guard(async () => setChips(await localService.listChips())), [guard]);
  const refreshAi = useCallback(() => guard(async () => {
    setSettings(await localService.getSettings());
    try { setModels((await localService.aiModels()).models ?? []); } catch { /* offline provider */ }
  }), [guard]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'status') refreshStatus();
    else if (tab === 'projects') refreshProjects();
    else if (tab === 'datasheets') refreshDocs(docQuery);
    else if (tab === 'libraries') refreshLibs();
    else if (tab === 'chips') refreshChips();
    else if (tab === 'ai') refreshAi();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  const saveProject = () =>
    guard(async () => {
      const payload = buildVlxPayload({ name: projectName || 'Local project' });
      const fields = payloadToProjectFields(payload);
      const current = (useProjectStore.getState().currentProject ?? null) as { localId?: string; name?: string } | null;
      const name = projectName.trim() || current?.name || 'Local project';
      if (current?.localId) {
        await localService.updateProject(current.localId, { name, ...fields });
      } else {
        const created = await localService.createProject({ name, visibility: 'private', board_type: payload.boards[0]?.boardKind ?? 'arduino-uno', ...fields });
        (useProjectStore.getState() as unknown as { setCurrentProject?: (p: unknown) => void }).setCurrentProject?.({ ...current, localId: created.id, name: created.name });
      }
      setProjects(await localService.listProjects());
    });

  const importPioFolder = () =>
    guard(async () => {
      if (!pioPath.trim()) throw new Error('Enter the folder of a PlatformIO project (the one with platformio.ini)');
      const res = await localService.pioImport({ path: pioPath.trim(), env: pioEnv.trim() || undefined });
      setPioResult(res);
      if (res.project) loadLocalProjectIntoCanvas(res.project);
      setProjects(await localService.listProjects());
    });

  const importPioZip = (file: File) =>
    guard(async () => {
      const res = await localService.pioImportZip(file);
      setPioResult(res);
      if (res.project) loadLocalProjectIntoCanvas(res.project);
      setProjects(await localService.listProjects());
    });

  const bomCsv = () =>
    guard(async () => {
      const comps = useSimulatorStore.getState().components as unknown as Array<{ metadataId?: string; id?: string }>;
      const meta: Record<string, never> = {};
      for (const c of comps) {
        const m = registry.getById(c.metadataId ?? '');
        if (m) (meta as Record<string, unknown>)[m.id] = m;
      }
      let csv = '';
      try {
        csv = await localService.exportBomCsv(comps, meta);
      } catch {
        csv = componentsToBomCsv(comps as never, meta as never);
      }
      downloadBlob(new Blob([csv], { type: 'text/csv' }), 'velxio-bom.csv');
    });

  const schematic = (kind: 'svg' | 'png') => {
    const s = useSimulatorStore.getState() as unknown as {
      components?: Array<Record<string, unknown>>;
      wires?: Array<Record<string, unknown>>;
    };
    const parts = (s.components ?? []).map((c) => c as never);
    const wires = (s.wires ?? []).map((w) => w as never);
    if (kind === 'svg') downloadSchematicSvg(parts, wires);
    else downloadSchematicPng(parts, wires).catch((e) => setError(String(e)));
  };

  const adapters = useMemo(
    () =>
      Object.entries(status?.adapters ?? {})
        .filter(([, info]) => info && typeof info === 'object' && typeof info.available === 'boolean')
        .map(([name, info]) => [name, info as { available: boolean; note?: string }] as const),
    [status],
  );

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} style={{ ...box, right: 14, bottom: 14, padding: '8px 12px', borderRadius: 8, border: '1px solid #2f9e6e', background: '#12321f', color: '#d7ffe9', cursor: 'pointer', fontWeight: 600 }}>
        ⚡ Local
      </button>
    );
  }

  const tabBtn = (t: Tab, label: string) => (
    <button type="button" onClick={() => setTab(t)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid ' + (tab === t ? '#2f9e6e' : '#2b3644'), background: tab === t ? '#173b25' : '#121a24', color: '#dbe6f0', cursor: 'pointer' }}>
      {label}
    </button>
  );

  return (
    <div style={{ ...box, right: 14, bottom: 14, width: 430, maxHeight: '78vh', display: 'flex', flexDirection: 'column', background: '#0d141d', border: '1px solid #2b3644', borderRadius: 10, boxShadow: '0 12px 32px rgba(0,0,0,.55)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: '1px solid #223041' }}>
        <strong style={{ color: '#7ee2a8' }}>Local</strong>
        <span style={{ fontSize: 11, opacity: 0.65 }}>{busy ? 'working…' : 'unlocked build'}</span>
        <button type="button" onClick={() => setOpen(false)} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#9fb3c8', cursor: 'pointer', fontSize: 16 }}>×</button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '6px 8px', borderBottom: '1px solid #223041' }}>
        {tabBtn('status', 'Status')}{tabBtn('projects', 'Projects')}{tabBtn('datasheets', 'Datasheets')}
        {tabBtn('libraries', 'Libraries')}{tabBtn('chips', 'Chips')}{tabBtn('ai', 'AI')}{tabBtn('exports', 'Exports')}
      </div>
      {error && <div style={{ margin: 8, padding: '4px 8px', background: '#3a1414', border: '1px solid #7a2a2a', borderRadius: 6, fontSize: 12 }}>{error}</div>}
      <div style={{ padding: 10, overflowY: 'auto', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {tab === 'status' && (
          <>
            <button type="button" onClick={refreshStatus} style={{ alignSelf: 'flex-start' }}>Refresh</button>
            {status && (
              <>
                <div style={{ opacity: 0.8 }}>v{status.version} · data: <code>{status.data_dir}</code></div>
                <div style={{ opacity: 0.8 }}>Projects: {status.projects} · Datasheets cached: {status.datasheets_cached}</div>
                <strong>Toolchains & adapters</strong>
                {adapters.length === 0 && <div style={{ opacity: 0.6 }}>No adapter manifest found (optional).</div>}
                {adapters.map(([name, info]) => (
                  <div key={name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>{name}</span>
                    <span style={{ color: info.available ? '#7ee2a8' : '#e2b96f' }}>{info.available ? 'available' : 'not installed (optional)'}</span>
                  </div>
                ))}
                <div style={{ opacity: 0.6 }}>Missing hardware adapters report a clear message at run time; they are never a paywall.</div>
                {status.pio && (
                  <div style={{ opacity: 0.8 }}>
                    PlatformIO: {status.pio.available ? (status.pio.source === 'system' ? 'installed on this computer' : 'bundled') : 'not available'}
                    {status.pio.platforms?.length ? ` · platforms: ${status.pio.platforms.join(', ')}` : ''}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === 'projects' && (
          <>
            <div style={{ display: 'flex', gap: 6 }}>
              <input placeholder="Project name" value={projectName} onChange={(e) => setProjectName(e.target.value)} style={{ flex: 1 }} />
              <button type="button" onClick={saveProject}>Save current</button>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" onClick={refreshProjects}>Refresh</button>
              <button type="button" onClick={() => pioZipRef.current?.click()}>Import PlatformIO .zip</button>
              <input
                ref={pioZipRef}
                type="file"
                accept=".zip"
                style={{ display: 'none' }}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) importPioZip(f); e.target.value = ''; }}
              />
            </div>
            <div style={{ border: '1px solid #1c2836', borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>Import PlatformIO project</strong>
              <input placeholder="Folder path (contains platformio.ini)" value={pioPath} onChange={(e) => setPioPath(e.target.value)} />
              <div style={{ display: 'flex', gap: 6 }}>
                <input placeholder="env (optional)" value={pioEnv} onChange={(e) => setPioEnv(e.target.value)} style={{ width: 110 }} />
                <button type="button" onClick={importPioFolder}>Import folder</button>
              </div>
              <div style={{ opacity: 0.6 }}>Compiles in that folder. Edits saved in VS Code are picked up by Run.</div>
              {pioResult && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div>
                    {pioResult.name} · env {pioResult.env ?? '?'} · {pioResult.supported ? 'supported' : 'cannot be simulated'}
                  </div>
                  {pioResult.limitations?.map((line, idx) => (
                    <div key={idx} style={{ color: '#e2b96f' }}>• {line}</div>
                  ))}
                </div>
              )}
            </div>
            {projects.map((p) => (
              <div key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', borderBottom: '1px solid #1c2836', paddingBottom: 4 }}>
                <span style={{ flex: 1 }}>{p.name} <span style={{ opacity: 0.5 }}>({p.updated_at?.slice(0, 16).replace('T', ' ')})</span></span>
                <button type="button" onClick={() => { loadLocalProjectIntoCanvas(p); setError(null); }}>Open</button>
                <button type="button" onClick={() => guard(async () => { const full = await localService.getProject(p.id); loadLocalProjectIntoCanvas(full); })}>Open full</button>
                <button type="button" onClick={() => guard(async () => { await localService.deleteProject(p.id); setProjects(await localService.listProjects()); })}>Delete</button>
              </div>
            ))}
          </>
        )}

        {tab === 'datasheets' && (
          <>
            <div style={{ display: 'flex', gap: 6 }}>
              <input placeholder="Search datasheets" value={docQuery} onChange={(e) => setDocQuery(e.target.value)} style={{ flex: 1 }} />
              <button type="button" onClick={() => refreshDocs(docQuery)}>Search</button>
              <button type="button" onClick={() => guard(async () => { await localService.verifyDatasheets(); await refreshDocs(docQuery); })}>Verify</button>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" onClick={() => guard(async () => {
                const comps = (useSimulatorStore.getState().components as unknown as Array<{ metadataId?: string }>).map((c) => c.metadataId ?? '').filter(Boolean);
                if (comps.length) await localService.fetchForComponents(comps);
                setDocs(await localService.listDatasheets(docQuery));
              })}>Fetch for canvas parts</button>
            </div>
            {docs.map((d) => (
              <div key={d.id} style={{ borderBottom: '1px solid #1c2836', paddingBottom: 5 }}>
                <div style={{ fontWeight: 600 }}>{d.title}</div>
                <div style={{ opacity: 0.65 }}>{d.vendor} · {d.cached ? 'cached' : 'not cached'} · <code>{d.sha256?.slice(0, 12) ?? 'no hash'}</code></div>
                <div style={{ display: 'flex', gap: 6, marginTop: 3 }}>
                  <button type="button" onClick={() => guard(async () => { await localService.fetchDatasheet(d.id); setDocs(await localService.listDatasheets(docQuery)); })}>Download</button>
                  {d.cached && <a href={localService.datasheetFileUrl(d.id)} target="_blank" rel="noreferrer" style={{ color: '#7ee2a8' }}>Open PDF</a>}
                </div>
              </div>
            ))}
          </>
        )}

        {tab === 'libraries' && (
          <>
            <div style={{ display: 'flex', gap: 6 }}>
              <input ref={fileRef} type="file" accept=".zip" onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                guard(async () => { await localService.uploadLibrary(f); setLibs(await localService.listLibraries()); });
                e.target.value = '';
              }} />
              <button type="button" onClick={refreshLibs}>Refresh</button>
            </div>
            {libs.map((l) => (
              <div key={l.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{l.name} <span style={{ opacity: 0.5 }}>{l.size ? `${Math.round(l.size / 1024)} KB` : ''}</span></span>
                <button type="button" onClick={() => guard(async () => { await localService.deleteLibrary(l.name); setLibs(await localService.listLibraries()); })}>Delete</button>
              </div>
            ))}
            {libs.length === 0 && <div style={{ opacity: 0.6 }}>No custom libraries installed. Upload an Arduino library .zip.</div>}
          </>
        )}

        {tab === 'chips' && (
          <>
            <button type="button" onClick={refreshChips} style={{ alignSelf: 'flex-start' }}>Refresh</button>
            {chips.map((c) => (
              <div key={String(c.id)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{String(c.name)}</span>
                <button type="button" onClick={() => guard(async () => { await localService.deleteChip(String(c.id)); setChips(await localService.listChips()); })}>Delete</button>
              </div>
            ))}
            {chips.length === 0 && <div style={{ opacity: 0.6 }}>No saved chips yet.</div>}
          </>
        )}

        {tab === 'ai' && (
          <>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <label>Provider</label>
              <select value={String(settings.ai_provider ?? 'openai-compatible')} onChange={(e) => setSettings({ ...settings, ai_provider: e.target.value })}>
                <option value="openai-compatible">OpenAI-compatible</option>
                <option value="ollama">Ollama</option>
              </select>
            </div>
            <input placeholder="Base URL (e.g. http://localhost:11434/v1)" value={String(settings.ai_base_url ?? '')} onChange={(e) => setSettings({ ...settings, ai_base_url: e.target.value })} />
            <input placeholder="Model" list="local-ai-models" value={String(settings.ai_model ?? '')} onChange={(e) => setSettings({ ...settings, ai_model: e.target.value })} />
            <datalist id="local-ai-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
            <input type="password" placeholder={settings.ai_api_key_set ? 'API key set (leave blank to keep)' : 'API key (BYOK, optional for Ollama)'} value={String(settings.ai_api_key ?? '')} onChange={(e) => setSettings({ ...settings, ai_api_key: e.target.value })} />
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" onClick={() => guard(async () => { await localService.putSettings(settings); await refreshAi(); })}>Save settings</button>
              <button type="button" onClick={refreshAi}>Reload</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto', background: '#0a1017', padding: 6, borderRadius: 6 }}>
              {chatLog.map((m, i) => (
                <div key={i}><strong style={{ color: m.role === 'user' ? '#7ee2a8' : '#9fc7ff' }}>{m.role}:</strong> {m.content}</div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input placeholder="Ask the local AI…" value={chatInput} onChange={(e) => setChatInput(e.target.value)} style={{ flex: 1 }} />
              <button type="button" disabled={!chatInput.trim()} onClick={() => {
                const q = chatInput.trim();
                if (!q) return;
                setChatInput('');
                setChatLog((l) => [...l, { role: 'user', content: q }]);
                guard(async () => {
                  const res = await localService.aiChat([...chatLog, { role: 'user', content: q }]);
                  setChatLog((l) => [...l, { role: 'assistant', content: res.content || '(empty)' }]);
                }).catch(() => {});
              }}>Send</button>
            </div>
          </>
        )}

        {tab === 'exports' && (
          <>
            <button type="button" onClick={bomCsv}>Download BOM (CSV)</button>
            <button type="button" onClick={() => schematic('svg')}>Download schematic (SVG)</button>
            <button type="button" onClick={() => schematic('png')}>Download schematic (PNG)</button>
            <div style={{ opacity: 0.6 }}>BOM uses the canvas parts; schematic export draws parts and wires as an SVG/PNG diagram.</div>
          </>
        )}
      </div>
    </div>
  );
}
