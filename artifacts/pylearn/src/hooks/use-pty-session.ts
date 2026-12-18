import { useCallback, useRef, useState } from 'react';
import { useWebSocket } from './use-websocket';

const OFFLINE_MESSAGE =
  '\r\n[No connection to the server right now — reconnecting. Please press Run again in a moment.]\r\n';
const RESTART_MESSAGE =
  '\r\n[The server is restarting. Please wait a few seconds and press Run again.]\r\n';

export function usePtySession() {
  const [isRunning, setIsRunningState] = useState(false);
  // Mirror of isRunning readable from socket handlers without stale closures.
  const runningRef = useRef(false);
  const setIsRunning = useCallback((v: boolean) => {
    runningRef.current = v;
    setIsRunningState(v);
  }, []);
  const { emit, on } = useWebSocket('/api/ws');
  const onOutputRef = useRef<((data: string) => void) | null>(null);
  const onExitRef = useRef<((code: number) => void) | null>(null);

  const listen = useCallback((
    onOutput: (data: string) => void,
    onExit: (code: number) => void
  ) => {
    onOutputRef.current = onOutput;
    onExitRef.current = onExit;

    const off1 = on('pty-output', (msg: Record<string, unknown>) => {
      onOutputRef.current?.(msg.data as string);
    });

    const off2 = on('pty-exit', (msg: Record<string, unknown>) => {
      setIsRunning(false);
      onExitRef.current?.(msg.exitCode as number);
    });

    // Sent by the server on every (re)connect. If the program ended while the
    // Wi-Fi was down, its exit message was lost: without this the Run button
    // would stay on "Stop" forever.
    const off3 = on('run-state', (msg: Record<string, unknown>) => {
      if (!msg.running && runningRef.current) {
        setIsRunning(false);
        onExitRef.current?.(-1);
      }
    });

    const off4 = on('server-restarting', () => {
      if (runningRef.current) onOutputRef.current?.(RESTART_MESSAGE);
      setIsRunning(false);
    });

    return () => { off1(); off2(); off3(); off4(); };
  }, [on, setIsRunning]);

  const runCode = useCallback((files: { filename: string; content: string }[], activeFilename: string) => {
    const sent = emit('run-code', { files, activeFilename });
    if (!sent) {
      onOutputRef.current?.(OFFLINE_MESSAGE);
      setIsRunning(false);
      return;
    }
    setIsRunning(true);
  }, [emit, setIsRunning]);

  const sendInput = useCallback((data: string) => {
    emit('pty-input', { data });
  }, [emit]);

  const stopCode = useCallback(() => {
    emit('stop-code', {});
    setIsRunning(false);
  }, [emit, setIsRunning]);

  return { isRunning, runCode, sendInput, stopCode, listen };
}
