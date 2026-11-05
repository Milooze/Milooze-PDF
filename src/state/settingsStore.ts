import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { uid } from '@/lib/id';
import { DEFAULT_MODEL_ID, type AiModelInfo } from '@/ai/models';
import { BUILT_IN_PRESETS, DEFAULT_EXPORT_SETTINGS } from '@/export/presets';
import type { ExportPreset, ExportSettings, InkStroke } from './types';

export type Theme = 'dark' | 'light' | 'oled';

export interface SavedSignature {
  id: string;
  name: string;
  strokes: InkStroke[];
  /** Rapport largeur / hauteur de la signature dessinée. */
  aspect: number;
  color: string;
  width: number;
  createdAt: number;
}

interface SettingsState {
  theme: Theme;
  authorName: string;
  apiKey: string;
  aiModel: string;
  /** Modèles listés par l'API Models pour la clé courante (null : liste statique). */
  aiModels: AiModelInfo[] | null;
  aiModelsFetchedAt: number;
  customPresets: ExportPreset[];
  lastPresetId: string | null;
  exportSettings: ExportSettings;
  signatures: SavedSignature[];
  gridThumbWidth: number;
  autosave: boolean;

  setTheme(theme: Theme): void;
  toggleTheme(): void;
  setAuthorName(name: string): void;
  setApiKey(key: string): void;
  setAiModel(model: string): void;
  setAiModels(models: AiModelInfo[] | null): void;
  setExportSettings(patch: Partial<ExportSettings>): void;
  applyPreset(id: string): void;
  savePreset(name: string, description: string): ExportPreset;
  updatePreset(id: string, patch: Partial<Pick<ExportPreset, 'name' | 'description' | 'settings'>>): void;
  deletePreset(id: string): void;
  addSignature(sig: Omit<SavedSignature, 'id' | 'createdAt'>): SavedSignature;
  deleteSignature(id: string): void;
  setGridThumbWidth(px: number): void;
  setAutosave(on: boolean): void;
}

export function allPresets(custom: ExportPreset[]): ExportPreset[] {
  return [...BUILT_IN_PRESETS, ...custom];
}

// Migration des préférences enregistrées avant le renommage du projet.
try {
  if (typeof localStorage !== 'undefined' && !localStorage.getItem('milooze:settings')) {
    const legacy = localStorage.getItem('par:settings');
    if (legacy) localStorage.setItem('milooze:settings', legacy);
  }
} catch {
  /* stockage indisponible (navigation privée) */
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      authorName: '',
      apiKey: '',
      aiModel: DEFAULT_MODEL_ID,
      aiModels: null,
      aiModelsFetchedAt: 0,
      customPresets: [],
      lastPresetId: null,
      exportSettings: DEFAULT_EXPORT_SETTINGS,
      signatures: [],
      gridThumbWidth: 200,
      autosave: true,

      setTheme(theme) {
        set({ theme });
      },
      toggleTheme() {
        // Clair ↔ sombre ; depuis le noir OLED, retour au clair.
        set({ theme: get().theme === 'light' ? 'dark' : 'light' });
      },
      setAuthorName(authorName) {
        set({ authorName });
      },
      setApiKey(apiKey) {
        const key = apiKey.trim();
        // La liste des modèles dépend de la clé (organisation, accès).
        if (key !== get().apiKey) set({ apiKey: key, aiModels: null, aiModelsFetchedAt: 0 });
      },
      setAiModel(aiModel) {
        set({ aiModel });
      },
      setAiModels(aiModels) {
        const current = get().aiModel;
        const keep = !aiModels || aiModels.some((m) => m.id === current);
        set({
          aiModels,
          aiModelsFetchedAt: aiModels ? Date.now() : 0,
          aiModel: keep ? current : (aiModels.find((m) => m.id === DEFAULT_MODEL_ID) ?? aiModels[0]).id,
        });
      },
      setExportSettings(patch) {
        set((s) => ({ exportSettings: { ...s.exportSettings, ...patch }, lastPresetId: null }));
      },
      applyPreset(id) {
        const preset = allPresets(get().customPresets).find((p) => p.id === id);
        if (preset) set({ exportSettings: { ...preset.settings }, lastPresetId: id });
      },
      savePreset(name, description) {
        const preset: ExportPreset = {
          id: uid('preset_'),
          name: name.trim() || 'Préréglage',
          description: description.trim(),
          builtIn: false,
          settings: { ...get().exportSettings },
        };
        set((s) => ({ customPresets: [...s.customPresets, preset], lastPresetId: preset.id }));
        return preset;
      },
      updatePreset(id, patch) {
        set((s) => ({ customPresets: s.customPresets.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
      },
      deletePreset(id) {
        set((s) => ({
          customPresets: s.customPresets.filter((p) => p.id !== id),
          lastPresetId: s.lastPresetId === id ? null : s.lastPresetId,
        }));
      },
      addSignature(sig) {
        const saved: SavedSignature = { ...sig, id: uid('sig_'), createdAt: Date.now() };
        set((s) => ({ signatures: [saved, ...s.signatures].slice(0, 8) }));
        return saved;
      },
      deleteSignature(id) {
        set((s) => ({ signatures: s.signatures.filter((x) => x.id !== id) }));
      },
      setGridThumbWidth(gridThumbWidth) {
        set({ gridThumbWidth: Math.min(360, Math.max(120, Math.round(gridThumbWidth))) });
      },
      setAutosave(autosave) {
        set({ autosave });
      },
    }),
    {
      name: 'milooze:settings',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        theme: s.theme,
        authorName: s.authorName,
        apiKey: s.apiKey,
        aiModel: s.aiModel,
        aiModels: s.aiModels,
        aiModelsFetchedAt: s.aiModelsFetchedAt,
        customPresets: s.customPresets,
        lastPresetId: s.lastPresetId,
        exportSettings: s.exportSettings,
        signatures: s.signatures,
        gridThumbWidth: s.gridThumbWidth,
        autosave: s.autosave,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SettingsState>;
        return {
          ...current,
          ...p,
          exportSettings: { ...DEFAULT_EXPORT_SETTINGS, ...(p.exportSettings ?? {}) },
        };
      },
    },
  ),
);

export function authorName(): string {
  return useSettings.getState().authorName.trim() || 'Relecteur';
}
