import { useCallback, useRef, useState } from 'react';
import { useWebSocket } from './use-websocket';
import { t } from '@/lib/i18n';

const OFFLINE_MESSAGE =
  `\r\n${t('ui.offline')}\r\n`;
const RESTART_MESSAGE =
  `\r\n${t('ui.restarting')}\r\n`;

const newRunId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function usePtySession() {
  const [isRunning, setIsRunningState] = useState(false);
  // Mirror of isRunning readable from socket handlers without stale closures.
  const runningRef = useRef(false);
  const setIsRunning = useCallback((v: boolean) => {
    runningRef.current = v;
    setIsRunningState(v);
  }, []);
  // The run on the screen. Messages of an older one (its late end above all) do not count.
  const runIdRef = useRef<string | undefined>(undefined);
  const { emit, on } = useWebSocket('/api/ws');
  const onOutputRef = useRef<((data: string) => void) | null>(null);
  const onExitRef = useRef<((code: number) => void) | null>(null);

  const listen = useCallback((
    onOutput: (data: string) => void,
    onExit: (code: number) => void,
    /** The server starts a run: this tab's own one or that of another tab. */
    onStart: () => void,
  ) => {
    onOutputRef.current = onOutput;
    onExitRef.current = onExit;
    const isOld = (msg: Record<string, unknown>) =>
      typeof msg.runId === 'string' && runIdRef.current !== undefined && msg.runId !== runIdRef.current;

    const off0 = on('run-started', (msg: Record<string, unknown>) => {
      // An older click of this tab whose message comes late: the newer run is on its way.
      if (ownRuns.current.has(msg.runId as string) && isOld(msg)) return;
      runIdRef.current = msg.runId as string | undefined;
      setIsRunning(true);
      onStart();
    });

    const off1 = on('pty-output', (msg: Record<string, unknown>) => {
      if (!isOld(msg)) onOutputRef.current?.(msg.data as string);
    });

    const off2 = on('pty-exit', (msg: Record<string, unknown>) => {
      if (isOld(msg)) return;
      setIsRunning(false);
      onExitRef.current?.(msg.exitCode as number);
    });

    // Sent by the server on every (re)connect. If the program ended while the
    // Wi-Fi was down, its exit message was lost: without this the Run button
    // would stay on "Stop" forever. And after a reload a program that is still
    // running needs its Stop button back.
    const off3 = on('run-state', (msg: Record<string, unknown>) => {
      if (msg.running) {
        runIdRef.current = msg.runId as string | undefined;
        setIsRunning(true);
      } else if (runningRef.current) {
        setIsRunning(false);
        onExitRef.current?.(-1);
      }
    });

    const off4 = on('server-restarting', () => {
      if (runningRef.current) onOutputRef.current?.(RESTART_MESSAGE);
      setIsRunning(false);
    });

    return () => { off0(); off1(); off2(); off3(); off4(); };
  }, [on, setIsRunning]);

  const ownRuns = useRef(new Set<string>());

  const runCode = useCallback((files: { filename: string; content: string }[], activeFilename: string) => {
    const runId = newRunId();
    const sent = emit('run-code', { files, activeFilename, runId });
    if (!sent) {
      onOutputRef.current?.(OFFLINE_MESSAGE);
      setIsRunning(false);
      return;
    }
    ownRuns.current.add(runId);
    runIdRef.current = runId;
    setIsRunning(true);
  }, [emit, setIsRunning]);

  const sendInput = useCallback((data: string) => {
    emit('pty-input', { data });
  }, [emit]);

  const stopCode = useCallback(() => {
    emit('stop-code', { runId: runIdRef.current });
    setIsRunning(false);
  }, [emit, setIsRunning]);

  return { isRunning, runCode, sendInput, stopCode, listen };
}
