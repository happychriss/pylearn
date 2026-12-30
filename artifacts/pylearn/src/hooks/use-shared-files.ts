import { useEffect, useState } from 'react';
import type { ServerDocMessage } from '@workspace/collab';
import { SharedFiles } from '@/lib/shared-files';
import { useWebSocket } from '@/hooks/use-websocket';
import { useWorkspaceStore } from '@/store/workspace';

const MESSAGES = ['doc-state', 'doc-update', 'doc-ack', 'doc-saved', 'doc-error'];

/**
 * Shares the open files live with everyone else in this workspace. Used by the student's
 * page and by the teacher's view of it, so both behave the same. Null during the first render.
 */
export function useSharedFiles(): SharedFiles | null {
  const { emit, on, onConnect } = useWebSocket('/api/ws');
  const [shared, setShared] = useState<SharedFiles | null>(null);

  useEffect(() => {
    const s = new SharedFiles(({ type, ...data }) => emit(type, data));
    const offs = [
      ...MESSAGES.map((type) => on(type, (msg) => s.receive(msg as unknown as ServerDocMessage))),
      onConnect(() => s.connected()),
    ];
    setShared(s);
    return () => {
      offs.forEach((off) => off());
      s.dispose();
      setShared(null);
    };
  }, [emit, on, onConnect]);

  const openFiles = useWorkspaceStore((s) => s.openFiles);
  useEffect(() => shared?.recover(openFiles), [shared, openFiles]);

  return shared;
}
