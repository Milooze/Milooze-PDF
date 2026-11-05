import { useEffect } from 'react';
import { availableActions, redo, undo } from '@/app/actions';
import { activateTool } from '@/components/canvas/ToolPalette';
import { isTypingTarget, modKey } from '@/lib/platform';
import { deleteElements, duplicateElements, nudgeElements, rotatePages } from '@/state/commands';
import { getDoc, useDocStore } from '@/state/documentStore';
import { openFromPicker } from '@/state/fileActions';
import { deletePagesWithUndo, goToPage } from '@/state/pageActions';
import { saveProjectFile } from '@/state/session';
import { nextZoomStep, useUiStore, type ToolId } from '@/state/uiStore';

const TOOL_KEYS: Record<string, ToolId> = {
  v: 'select',
  h: 'hand',
  t: 'text',
  m: 'shape',
  l: 'highlight',
  u: 'underline',
  x: 'strike',
  n: 'note',
  s: 'stamp',
  d: 'draw',
  g: 'signature',
  i: 'image',
};

/** Raccourcis clavier globaux de l'espace de travail. */
export function useShortcuts(): void {
  useEffect(() => {
    let nudgeKey = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      const ui = useUiStore.getState();
      const doc = getDoc();
      const mod = modKey(e);
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const typing = isTypingTarget(e.target);

      // Raccourcis toujours actifs (même dans un champ).
      if (mod && key === 'k') {
        e.preventDefault();
        ui.openDialog(ui.dialog === 'palette' ? null : 'palette');
        return;
      }
      if (ui.dialog) return;
      if (mod && key === 's') {
        e.preventDefault();
        if (!doc) return;
        if (e.shiftKey) saveProjectFile();
        else ui.openDialog('export');
        return;
      }
      if (mod && key === 'o') {
        e.preventDefault();
        void openFromPicker();
        return;
      }
      if (typing) return;

      if (e.code === 'Space' && !mod) {
        e.preventDefault();
        if (!e.repeat) ui.setSpaceHeld(true);
        return;
      }
      if (!doc) return;

      if (mod) {
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
        } else if (key === 'y') {
          e.preventDefault();
          redo();
        } else if (key === 'd') {
          e.preventDefault();
          duplicateElements(ui.selectedElementIds);
        } else if (key === 'a') {
          e.preventDefault();
          const page = doc.pages.find((p) => p.id === ui.activePageId);
          if (page) ui.selectElements(page.elements.map((el) => el.id), page.id);
        } else if (key === '=' || key === '+' || e.code === 'NumpadAdd') {
          e.preventDefault();
          ui.setZoom(nextZoomStep(ui.zoom, 1));
        } else if (key === '-' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          ui.setZoom(nextZoomStep(ui.zoom, -1));
        } else if (e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault();
          ui.setZoom(1);
        }
        return;
      }

      if (e.shiftKey && e.code === 'Digit1') return void (e.preventDefault(), ui.setFitMode('page'));
      if (e.shiftKey && e.code === 'Digit2') return void (e.preventDefault(), ui.setFitMode('width'));
      if (e.shiftKey && key === 'g') return void ui.setViewMode(ui.viewMode === 'grid' ? 'page' : 'grid');
      if (e.shiftKey && key === 'c') return void ui.setDiffOpen(!ui.diffOpen);
      if (key === 'r' && !e.altKey) {
        const ids = ui.viewMode === 'grid' && ui.selectedPageIds.length ? ui.selectedPageIds : ui.activePageId ? [ui.activePageId] : [];
        if (ids.length) rotatePages(ids, e.shiftKey ? -90 : 90);
        return;
      }
      if (key === '?') return void ui.openDialog('shortcuts');
      if (key === '[' || (e.code === 'BracketLeft' && !e.altKey)) return void ui.setLeftOpen(!ui.leftOpen);
      if (key === ']' || (e.code === 'BracketRight' && !e.altKey)) return void ui.setRightOpen(!ui.rightOpen);
      if (key === 'PageDown') return void (e.preventDefault(), goToPage(1));
      if (key === 'PageUp') return void (e.preventDefault(), goToPage(-1));

      if (key === 'Delete' || key === 'Backspace') {
        if (ui.selectedElementIds.length) {
          e.preventDefault();
          deleteElements(ui.selectedElementIds);
        } else if (ui.viewMode === 'grid' && ui.selectedPageIds.length) {
          e.preventDefault();
          deletePagesWithUndo(ui.selectedPageIds);
        }
        return;
      }
      if (key === 'Escape') {
        if (ui.selectedElementIds.length) ui.selectElements([]);
        else if (ui.selectedPageIds.length) ui.setSelectedPages([]);
        else if (ui.tool !== 'select') ui.setTool('select');
        else if (ui.diffOpen) ui.setDiffOpen(false);
        return;
      }
      if (key === 'Enter' && ui.selectedElementIds.length === 1) {
        const el = doc.pages.flatMap((p) => p.elements).find((x) => x.id === ui.selectedElementIds[0]);
        if (el?.type === 'text') {
          e.preventDefault();
          ui.setEditingText(el.id);
        }
        return;
      }
      if (key.startsWith('Arrow') && ui.selectedElementIds.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
        const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
        if (!e.repeat) nudgeKey = Date.now();
        nudgeElements(ui.selectedElementIds, dx, dy, `nudge:${nudgeKey}`);
        return;
      }
      if (!e.altKey && !e.shiftKey && TOOL_KEYS[key]) {
        activateTool(TOOL_KEYS[key]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') useUiStore.getState().setSpaceHeld(false);
      if (e.key.startsWith('Arrow')) useDocStore.getState().seal();
    };
    const onBlur = () => useUiStore.getState().setSpaceHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
}

export { availableActions };
