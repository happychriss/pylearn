import { useState } from 'react';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/lib/i18n';
import type { StudentGroup } from '@/lib/student-groups';

// The teacher's own demo account is not a student and gets no card.
const TEACHER_DEMO_ID = 'teacher-demo';

export function LoginCardsButton({ group }: { group: StudentGroup }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const cards = group.accounts.filter(a => a.id !== TEACHER_DEMO_ID);
  if (cards.length === 0) return null;

  const download = async () => {
    setBusy(true);
    try {
      // Loaded on demand: students never need the PDF code.
      const { createLoginCardsPdf } = await import('@/lib/login-cards-pdf');
      const title = group.name ?? t('admin.group_none');
      const bytes = await createLoginCardsPdf(title, window.location.host, cards);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${t('admin.cards_file_prefix')}-${title.replace(/[^\p{L}\p{N}]+/gu, '-')}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      console.error('Login card PDF failed:', err);
      toast({ title: t('ui.error'), description: t('admin.cards_error'), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button variant="outline" size="sm" onClick={download} disabled={busy}>
      <Printer className="w-4 h-4 mr-2" /> {t('admin.cards_download')}
    </Button>
  );
}
