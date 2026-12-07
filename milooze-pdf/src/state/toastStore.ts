import { create } from 'zustand';
import { uid } from '@/lib/id';

export type ToastKind = 'success' | 'error' | 'warning' | 'info' | 'loading';

export interface Toast {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  action?: { label: string; run: () => void };
  /** 0–1 pour une barre de progression (toasts « loading »). */
  progress?: number;
  duration: number;
}

interface ToastState {
  toasts: Toast[];
  push(t: Omit<Toast, 'id' | 'duration'> & { id?: string; duration?: number }): string;
  update(id: string, patch: Partial<Omit<Toast, 'id'>>): void;
  dismiss(id: string): void;
}

const DEFAULT_DURATION: Record<ToastKind, number> = {
  success: 3500,
  info: 4000,
  warning: 6000,
  error: 8000,
  loading: 0,
};

export const useToasts = create<ToastState>()((set, get) => ({
  toasts: [],
  push(t) {
    const id = t.id ?? uid('t_');
    const toast: Toast = { ...t, id, duration: t.duration ?? DEFAULT_DURATION[t.kind] };
    set((s) => ({ toasts: [...s.toasts.filter((x) => x.id !== id), toast].slice(-5) }));
    return id;
  },
  update(id, patch) {
    const exists = get().toasts.some((x) => x.id === id);
    if (!exists) return;
    set((s) => ({
      toasts: s.toasts.map((x) =>
        x.id === id
          ? { ...x, ...patch, duration: patch.kind && patch.duration === undefined ? DEFAULT_DURATION[patch.kind] : (patch.duration ?? x.duration) }
          : x,
      ),
    }));
  },
  dismiss(id) {
    set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
  },
}));

export const toast = {
  success: (title: string, description?: string, action?: Toast['action']) =>
    useToasts.getState().push({ kind: 'success', title, description, action }),
  error: (title: string, description?: string) => useToasts.getState().push({ kind: 'error', title, description }),
  warning: (title: string, description?: string) => useToasts.getState().push({ kind: 'warning', title, description }),
  info: (title: string, description?: string, action?: Toast['action']) =>
    useToasts.getState().push({ kind: 'info', title, description, action }),
  loading: (title: string, description?: string) => useToasts.getState().push({ kind: 'loading', title, description }),
  update: (id: string, patch: Partial<Omit<Toast, 'id'>>) => useToasts.getState().update(id, patch),
  dismiss: (id: string) => useToasts.getState().dismiss(id),
};
