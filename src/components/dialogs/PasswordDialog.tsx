import { LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { TextInput } from '@/components/ui/Field';
import { useUiStore } from '@/state/uiStore';

export function PasswordDialog() {
  const req = useUiStore((s) => s.passwordRequest);
  const [value, setValue] = useState('');
  useEffect(() => setValue(''), [req]);
  return (
    <Dialog
      open={!!req}
      onOpenChange={(o) => !o && req?.resolve(null)}
      title="Document protégé"
      description={req ? `« ${req.fileName} » est chiffré. Saisissez son mot de passe pour l’ouvrir.` : undefined}
      icon={<LockKeyhole className="size-4" />}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={() => req?.resolve(null)}>
            Annuler
          </Button>
          <Button variant="primary" disabled={!value} onClick={() => req?.resolve(value)}>
            Déverrouiller
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value) req?.resolve(value);
        }}
        className="space-y-2"
      >
        <TextInput autoFocus type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Mot de passe" autoComplete="current-password" />
        {req?.reason === 'incorrect' && <p className="text-[12px] text-danger">Mot de passe incorrect, réessayez.</p>}
        <p className="text-[11.5px] text-fg-subtle">Le déchiffrement a lieu localement ; le mot de passe n’est jamais enregistré.</p>
      </form>
    </Dialog>
  );
}
