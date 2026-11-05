import { describe, expect, it } from 'vitest';
import { parsePageRevisions } from '../src/ai/claude';
import { modelInfo, supportsServerFallback } from '../src/ai/models';
import { keyCovers } from '../src/engine/erasedPreview';
import { isModified, noteRevision, originalRevision, revisionStats } from '../src/state/revisions';
import type { TextElement } from '../src/state/types';

function block(text: string): Pick<TextElement, 'text' | 'revisions' | 'provenance' | 'origin'> {
  return { text, revisions: [originalRevision(text, 0)], provenance: undefined, origin: { itemIndices: [1, 2], originalText: text } };
}

describe('couche delta des textes', () => {
  it('fusionne une frappe continue en une seule révision humaine', () => {
    const el = block('Bonjour');
    el.text = 'Bonjour à';
    noteRevision(el, 'human', { author: 'Léa' }, 1000);
    el.text = 'Bonjour à tous';
    noteRevision(el, 'human', { author: 'Léa' }, 2000);
    expect(el.revisions).toHaveLength(2);
    expect(el.revisions![1]).toMatchObject({ text: 'Bonjour à tous', source: 'human', author: 'Léa', at: 2000 });
    expect(el.provenance).toEqual({ source: 'human', at: 2000 });
  });

  it('crée une entrée par révision IA, avec modèle et consigne', () => {
    const el = block('Il faut que on corrige');
    el.text = 'Il faut que l’on corrige';
    noteRevision(el, 'ai', { author: 'Claude', model: 'claude-opus-5-5', instruction: 'Corriger' }, 10);
    el.text = 'Nous devons corriger';
    noteRevision(el, 'ai', { author: 'Claude', model: 'claude-opus-5-5', instruction: 'Plus formel' }, 20);
    expect(el.revisions!.map((r) => r.source)).toEqual(['original', 'ai', 'ai']);
    expect(el.provenance).toEqual({ source: 'ai', at: 20, model: 'claude-opus-5-5' });
  });

  it('sépare les auteurs et les sessions éloignées', () => {
    const el = block('A');
    el.text = 'AB';
    noteRevision(el, 'human', { author: 'Léa' }, 0);
    el.text = 'ABC';
    noteRevision(el, 'human', { author: 'Marc' }, 1);
    el.text = 'ABCD';
    noteRevision(el, 'human', { author: 'Marc' }, 10 * 60 * 1000);
    expect(el.revisions).toHaveLength(4);
  });

  it('initialise l’historique d’un bloc sans révisions et compte les modifications', () => {
    const el: Pick<TextElement, 'text' | 'revisions' | 'provenance' | 'origin'> = { text: 'Neuf', revisions: undefined, provenance: undefined, origin: { itemIndices: [], originalText: 'Ancien' } };
    noteRevision(el, 'human', { author: 'Léa' }, 5);
    expect(el.revisions!.map((r) => r.source)).toEqual(['original', 'human']);
    expect(isModified(el as unknown as TextElement)).toBe(true);
    const stats = revisionStats([el as unknown as TextElement, { ...block('x'), provenance: { source: 'ai', at: 1 }, text: 'y' } as unknown as TextElement]);
    expect(stats).toEqual({ modified: 2, ai: 1, human: 1 });
  });
});

describe('révision de page par Claude', () => {
  it('garde les blocs connus, sans doublon, et tolère un préambule', () => {
    const raw = 'Voici : {"revisions":[{"id":"1","text":" Texte corrigé ","reason":"accord"},{"id":"9","text":"x","reason":""},{"id":"1","text":"bis","reason":""},{"id":"2","text":"Autre"}]}';
    expect(parsePageRevisions(raw, new Set(['1', '2']))).toEqual([
      { id: '1', text: 'Texte corrigé', reason: 'accord' },
      { id: '2', text: 'Autre', reason: '' },
    ]);
  });

  it('signale une réponse illisible', () => {
    expect(() => parsePageRevisions('pas de JSON', new Set(['1']))).toThrow(/illisible/);
    expect(() => parsePageRevisions('{"revisions": 3}', new Set(['1']))).toThrow(/illisible/);
  });
});

describe('catalogue des modèles', () => {
  it('connaît les modèles actuels et le repli serveur', () => {
    expect(modelInfo('claude-opus-5-5', null)).toMatchObject({ label: 'Claude Opus 5.5', effort: true });
    expect(modelInfo('claude-inconnu', null)).toMatchObject({ label: 'claude-inconnu', effort: false, structured: false });
    expect(supportsServerFallback('claude-sonnet-5-5')).toBe(true);
    expect(supportsServerFallback('claude-haiku-5-5')).toBe(false);
  });
});

describe('aperçu de l’effacement natif', () => {
  it('réutilise un aperçu tant qu’aucun bloc effacé n’a disparu', () => {
    const prev = 'src#0|t1=1,2';
    expect(keyCovers('src#0|t1=1,2;t2=5', prev)).toBe(true);
    expect(keyCovers('src#0|t2=5', prev)).toBe(false);
    expect(keyCovers('src#1|t1=1,2', prev)).toBe(false);
  });
});
