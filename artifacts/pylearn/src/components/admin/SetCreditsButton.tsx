import { useState, type FormEvent } from 'react';
import { useSetStudentCredits } from '@workspace/api-client-react';
import { Coins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/lib/i18n';
import { DEFAULT_CREDITS, MAX_CREDITS, parseCredits } from '@/lib/student-groups';

interface SetCreditsButtonProps {
  /** Leave out for the whole class. */
  groupName?: string;
  count: number;
  onDone: () => void;
}

/** Gives every account of a group, or of the whole class, the same number of AI credits. */
export function SetCreditsButton({ groupName, count, onDone }: SetCreditsButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [credits, setCredits] = useState(String(DEFAULT_CREDITS));
  const setStudentCredits = useSetStudentCredits();
  const aiCredits = parseCredits(credits);
  const inputId = `credits-${groupName ?? 'all'}`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (aiCredits === null || setStudentCredits.isPending) return;
    const data = groupName === undefined
      ? { scope: 'all' as const, aiCredits }
      : { scope: 'group' as const, groupName, aiCredits };
    setStudentCredits.mutate({ data }, {
      onSuccess: (result) => {
        setOpen(false);
        onDone();
        toast({ title: t('ui.credits_set'), description: t('ui.credits_set_desc', { accounts: result.updated, credits: result.aiCredits }) });
      },
      onError: () => toast({ title: t('ui.error'), description: t('ui.credits_set_error'), variant: 'destructive' }),
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <Coins className="w-4 h-4 mr-2" /> {t(groupName === undefined ? 'admin.credits_set_all' : 'admin.credits_set_group')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <form onSubmit={submit} className="space-y-3">
          <Label htmlFor={inputId}>
            {groupName === undefined
              ? t('admin.credits_set_label_all', { count })
              : t('admin.credits_set_label_group', { count, name: groupName })}
          </Label>
          <div className="flex gap-2">
            <Input id={inputId} type="number" min={0} max={MAX_CREDITS} value={credits} onChange={e => setCredits(e.target.value)} />
            <Button type="submit" disabled={aiCredits === null || setStudentCredits.isPending}>{t('admin.credits_set_submit')}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('admin.credits_set_hint', { max: MAX_CREDITS })}</p>
        </form>
      </PopoverContent>
    </Popover>
  );
}
