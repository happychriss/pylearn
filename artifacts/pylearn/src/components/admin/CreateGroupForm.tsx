import { useRef, useState, type FormEvent } from 'react';
import { useCreateStudentGroup } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/lib/i18n';
import { DEFAULT_CREDITS, MAX_CREDITS, parseCredits } from '@/lib/student-groups';

const MAX_STUDENTS = 40; // same limit as CreateStudentGroupBody in openapi.yaml

export function CreateGroupForm({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [count, setCount] = useState('');
  const [credits, setCredits] = useState(String(DEFAULT_CREDITS));
  const createGroup = useCreateStudentGroup();
  // isPending only updates on the next render, too late to stop a double click.
  const submitting = useRef(false);

  const countNumber = Number(count);
  const aiCredits = parseCredits(credits);
  const valid = aiCredits !== null && name.trim() !== '' && Number.isInteger(countNumber) && countNumber >= 1 && countNumber <= MAX_STUDENTS;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || submitting.current) return;
    submitting.current = true;
    createGroup.mutate({ data: { name: name.trim(), count: countNumber, aiCredits } }, {
      onSuccess: (group) => {
        toast({ title: t('admin.group_created'), description: t('admin.group_created_desc', { count: group.students.length, name: group.name }) });
        onCreated();
      },
      onError: (error) => {
        const exists = (error as { status?: number }).status === 409;
        toast({ title: t('ui.error'), description: t(exists ? 'admin.group_exists' : 'admin.group_create_error'), variant: 'destructive' });
      },
      onSettled: () => { submitting.current = false; },
    });
  };

  return (
    <form onSubmit={submit} className="mb-6 p-4 rounded-xl border-2 border-primary/20 bg-primary/5">
      <h3 className="font-semibold mb-3">{t('admin.group_new_section')}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="group-name">{t('admin.group_name_label')}</Label>
          <Input id="group-name" autoFocus maxLength={60} className="w-64" placeholder={t('admin.group_name_placeholder')} value={name} onChange={e => setName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="group-count">{t('admin.group_count_label')}</Label>
          <Input id="group-count" type="number" min={1} max={MAX_STUDENTS} className="w-40" placeholder={`1–${MAX_STUDENTS}`} value={count} onChange={e => setCount(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="group-credits">{t('admin.group_credits_label')}</Label>
          <Input id="group-credits" type="number" min={0} max={MAX_CREDITS} className="w-40" value={credits} onChange={e => setCredits(e.target.value)} />
        </div>
        <Button type="submit" disabled={!valid || createGroup.isPending}>
          {createGroup.isPending ? t('admin.students_creating') : t('common.create')}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      </div>
      <p className="text-xs text-muted-foreground mt-3">{t('admin.group_form_hint')}</p>
    </form>
  );
}
