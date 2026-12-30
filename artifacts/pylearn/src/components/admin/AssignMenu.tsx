import { useState } from 'react';
import type { StudentAccountInfo } from '@workspace/api-client-react';
import { ChevronDown, User, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/lib/i18n';
import { groupAccounts, TEACHER_DEMO_ID } from '@/lib/student-groups';

interface AssignMenuProps {
  kind: 'programs' | 'prompts';
  id: number;
  accounts: StudentAccountInfo[];
}

/** Assigns a program or prompt to the whole class, a group or a single student. */
export function AssignMenu({ kind, id, accounts: allAccounts }: AssignMenuProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const accounts = allAccounts.filter(a => a.id !== TEACHER_DEMO_ID);
  const groups = groupAccounts(accounts);

  const assign = async (targets: StudentAccountInfo[]) => {
    setBusy(true);
    try {
      // Check every response: on classroom WiFi some requests can fail, and the
      // teacher must know which students were left out.
      const results = await Promise.all(targets.map(async account => {
        try {
          const res = await fetch(`/api/admin/${kind}/${id}/assign`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ studentId: account.id }),
          });
          if (!res.ok) return { account, status: 'failed' as const };
          const body = await res.json().catch(() => ({}));
          return { account, status: body?.alreadyAssigned ? 'skipped' as const : 'sent' as const };
        } catch {
          return { account, status: 'failed' as const };
        }
      }));
      const sent = results.filter(r => r.status === 'sent').length;
      const skipped = results.filter(r => r.status === 'skipped').length;
      const failed = results.filter(r => r.status === 'failed');
      const parts = [t(sent === 1 ? 'ui.sent_to_one' : 'ui.sent_to_other', { count: sent })];
      if (skipped) parts.push(t('ui.already_had', { count: skipped }));
      if (failed.length) {
        toast({
          title: t('ui.some_failed'),
          description: t('ui.some_failed_desc', { sent: parts.join(', '), names: failed.map(f => f.account.displayName).join(', ') }),
          variant: 'destructive',
        });
      } else {
        toast({ title: t('ui.assigned'), description: parts.join(', ') });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="text-primary border-primary/30 hover:bg-primary/10" disabled={busy}>
          {busy ? t('ui.assigning') : t('ui.assign_menu')} <ChevronDown className="w-3 h-3 ml-1" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px] max-h-80 overflow-y-auto">
        {accounts.length === 0 ? (
          <DropdownMenuLabel className="font-normal text-muted-foreground">{t('admin.programs_no_students')}</DropdownMenuLabel>
        ) : (
          <>
            <DropdownMenuItem className="font-semibold text-primary" onSelect={() => assign(accounts)}>
              <Users className="w-4 h-4" /> {t('ui.all_students', { count: accounts.length })}
            </DropdownMenuItem>
            {groups.map(group => group.name !== null && (
              <DropdownMenuItem key={group.name} className="font-semibold" onSelect={() => assign(group.accounts)}>
                <Users className="w-4 h-4" /> {group.name} ({group.accounts.length})
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t('ui.assign_single')}</DropdownMenuLabel>
            {groups.flatMap(group => group.accounts).map(account => (
              <DropdownMenuItem key={account.id} onSelect={() => assign([account])}>
                <User className="w-4 h-4" /> {account.displayName}
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
