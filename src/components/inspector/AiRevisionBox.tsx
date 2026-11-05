import { KeyRound, MessageSquarePlus, Sparkles, Square } from 'lucide-react';
import { useState } from 'react';
import { QUICK_PROMPTS, modelInfo } from '@/ai/models';
import { ProposalCard } from '@/components/ai/ProposalCard';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Field';
import { rejectProposal, reviseElement, useAiStore } from '@/state/aiStore';
import { addElement } from '@/state/commands';
import { createNote } from '@/state/factories';
import { authorName, useSettings } from '@/state/settingsStore';
import type { TextElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';

/** Révision IA d'un bloc : consigne, proposition « Ancien / Nouveau », validation. */
export function AiRevisionBox({ el, pageId }: { el: TextElement; pageId: string }) {
  const apiKey = useSettings((s) => s.apiKey);
  const model = useSettings((s) => modelInfo(s.aiModel, s.aiModels).label);
  const proposal = useAiStore((s) => s.proposals.find((p) => p.target.kind === 'element' && p.target.elementId === el.id));
  const [prompt, setPrompt] = useState('');
  const busy = proposal?.status === 'streaming';

  const run = (instruction: string) => {
    if (!instruction.trim() && apiKey) return;
    void reviseElement(pageId, el, instruction || QUICK_PROMPTS[0].prompt);
  };

  const asNote = () => {
    if (!prompt.trim()) return;
    const note = createNote(el.rect.x + el.rect.w + 8, el.rect.y + 8, authorName(), `Révision demandée : ${prompt.trim()}`, '#8B5CF6');
    addElement(pageId, note, 'Ajouter une demande de révision');
    setPrompt('');
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q.label}
            type="button"
            disabled={busy}
            onClick={() => {
              setPrompt(q.prompt);
              run(q.prompt);
            }}
            className="h-6 rounded-full border border-line bg-subtle px-2 text-[11px] font-medium text-fg-muted transition-colors hover:border-accent/40 hover:text-fg disabled:opacity-40"
          >
            {q.label}
          </button>
        ))}
      </div>
      <TextArea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run(prompt);
        }}
        placeholder="Ex. : « Remplace le ton familier par un ton institutionnel »"
        rows={3}
        disabled={busy}
      />
      <div className="flex gap-1.5">
        {busy ? (
          <Button size="sm" variant="secondary" className="flex-1" icon={<Square className="size-3" />} onClick={() => proposal && rejectProposal(proposal.id)}>
            Arrêter
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            className="flex-1"
            icon={apiKey ? <Sparkles className="size-3.5" /> : <KeyRound className="size-3.5" />}
            disabled={!prompt.trim() && !!apiKey}
            onClick={() => (apiKey ? run(prompt) : useUiStore.getState().openDialog('settings'))}
            title={apiKey ? `Modèle : ${model}` : undefined}
          >
            {apiKey ? 'Réviser avec Claude' : 'Configurer la clé API'}
          </Button>
        )}
        <Button size="sm" variant="secondary" icon={<MessageSquarePlus className="size-3.5" />} disabled={!prompt.trim() || busy} onClick={asNote} title="Consigner la consigne comme note de révision">
          Note
        </Button>
      </div>
      {apiKey && <p className="text-[10.5px] text-fg-subtle">Modèle : {model} · modifiable dans les paramètres</p>}
      {proposal && <ProposalCard proposal={proposal} onDone={() => setPrompt('')} />}
    </div>
  );
}
