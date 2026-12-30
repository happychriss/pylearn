import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@workspace/auth-web';
import { setSessionType } from '@/lib/session-type';

import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Sidebar } from '@/components/workspace/Sidebar';
import { EditorPanel, undoInActiveFile } from '@/components/workspace/EditorPanel';
import { AiPanel } from '@/components/workspace/AiPanel';
import { AiChatPanel } from '@/components/workspace/AiChatPanel';
import { AiPrivacyCheck } from '@/components/workspace/AiPrivacyCheck';
import { Terminal } from '@/components/workspace/Terminal';
import { OutputPanel } from '@/components/workspace/OutputPanel';
import { useListFiles, useCreateHelpRequest, useGetMyProfile, useGetStudentAiConfig, useListActiveCheatSheets, useGetTeacherLibrary, useResetTeacherFile, getGetTeacherLibraryQueryKey, type ProjectFile, getGetMyProfileQueryKey, getListFilesQueryKey, getGetStudentAiConfigQueryKey, getListActiveCheatSheetsQueryKey } from '@workspace/api-client-react';
import { useWorkspaceStore } from '@/store/workspace';
import { Button } from '@/components/ui/button';
import { Play, Square, Save, Maximize2, Minimize2, ChevronDown, ChevronUp, Hand, MessageSquare, Code, Monitor, Terminal as TerminalIcon, LogOut, Wifi, WifiOff, Info, ArrowLeft, Undo2, Redo2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { usePtySession } from '@/hooks/use-pty-session';
import { useConsoleAttention } from '@/hooks/use-console-attention';
import { useWebSocket } from '@/hooks/use-websocket';
import { useSharedFiles } from '@/hooks/use-shared-files';
import { imagesChanged } from '@/lib/image-names';
import { forgetDrafts } from '@/lib/shared-files';
import { useDisplayEvents } from '@/hooks/use-display-events';
import { isAiMode, useDailyAiPrivacyCheck } from '@/hooks/use-daily-ai-privacy-check';
import { toast } from '@/hooks/use-toast';
import { APP_VERSION } from '@/lib/version';
import { Logo } from '@/components/Logo';
import { useTranslation } from '@/lib/i18n';
import type { Terminal as XTerm } from '@xterm/xterm';

// Run and Stop sit in the same place, so the second half of a double click must not undo the first.
const DOUBLE_CLICK_MS = 500;
// The server refuses larger messages (2 MB). Umlauts and line ends make the message larger than the text.
const MAX_RUN_BYTES = 1_800_000;

/** The files that go to the server for a run: the program itself first, then the others, small ones first. */
function filesForRun<T extends { filename: string; content: string }>(active: T, others: T[]): { files: T[]; left: string[] } {
  const size = (f: T) => new TextEncoder().encode(JSON.stringify(f)).length;
  let total = size(active);
  const files = [active];
  const left: string[] = [];
  for (const { f, bytes } of others.map((f) => ({ f, bytes: size(f) })).sort((a, b) => a.bytes - b.bytes)) {
    if (total + bytes > MAX_RUN_BYTES) { left.push(f.filename); continue; }
    total += bytes;
    files.push(f);
  }
  return { files, left };
}

type FullscreenPanel = 'code' | null;

// Teacher workspace: survives a reload, so the file names do not flash up on the projector.
const FILES_HIDDEN_KEY = 'pylearn-teacher-files-hidden';
const LAST_FILE_KEY = 'pylearn-teacher-last-file';

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked: only lasts until reload */ }
}

// Shared panel header style — gradient from deep teal to primary
const PANEL_HEADER = 'flex items-center justify-between px-3 py-2 shrink-0 bg-gradient-to-r from-[hsl(185_65%_28%)] to-primary text-primary-foreground';
const PANEL_HEADER_BTN = 'h-6 px-2 text-[11px] gap-1 text-primary-foreground/70 hover:text-primary-foreground hover:bg-white/15';

export default function StudentWorkspace({ isTeacherDemo }: { isTeacherDemo?: boolean } = {}) {
  setSessionType('student');
  const { t } = useTranslation();
  const { user, isLoading, isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();
  const { data: profile, refetch: refetchProfile } = useGetMyProfile({ query: { queryKey: getGetMyProfileQueryKey(), enabled: isAuthenticated } });
  const { data: files } = useListFiles({}, { query: { queryKey: getListFilesQueryKey({}), enabled: isAuthenticated, refetchInterval: 5000 } });
  const { data: aiConfig, refetch: refetchAiConfig } = useGetStudentAiConfig({ query: { queryKey: getGetStudentAiConfigQueryKey(), enabled: isAuthenticated, refetchInterval: 10000 } });
  const { data: activeSheets = [], refetch: refetchSheets } = useListActiveCheatSheets({ query: { queryKey: getListActiveCheatSheetsQueryKey(), enabled: isAuthenticated, refetchInterval: 60000, staleTime: 0, refetchIntervalInBackground: true } });
  const { data: library } = useGetTeacherLibrary({ query: { queryKey: getGetTeacherLibraryQueryKey(), enabled: isAuthenticated && !!isTeacherDemo } });
  const resetFile = useResetTeacherFile();
  const queryClient = useQueryClient();
  const helpReq = useCreateHelpRequest();

  const {
    setOpenFiles,
    setActiveFile,
    activeFileId,
    liveText,
    unsaved,
    isAiChatOpen,
    toggleAiChat,
  } = useWorkspaceStore();

  const { isRunning, runCode, sendInput, stopCode, listen } = usePtySession();
  const {
    displayMessages, adventureState, hasDisplayContent, hasAdventureContent,
    clearQuestion, resetState: resetDisplay, setActiveTab: setDisplayActiveTab,
  } = useDisplayEvents();

  // Output is always visible — suppress "new event" badge permanently
  useEffect(() => { setDisplayActiveTab('output'); }, [setDisplayActiveTab]);

  // Clear the adventure question prompt when code stops running
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (wasRunningRef.current && !isRunning) {
      clearQuestion();
    }
    wasRunningRef.current = isRunning;
  }, [isRunning, clearQuestion]);

  const [teacherViewing, setTeacherViewing] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [pendingModeChange, setPendingModeChange] = useState<string | null>(null);
  const privacyCheck = useDailyAiPrivacyCheck(user?.id);
  const [sessionTerminatedReason, setSessionTerminatedReason] = useState<string | null>(null);
  // showConsole only matters when isVisualMode — starts hidden so output is clean on first display event
  const [showConsole, setShowConsole] = useState(false);
  const [consoleHasOutput, setConsoleHasOutput] = useState(false);
  const [fullscreenPanel, setFullscreenPanel] = useState<FullscreenPanel>(null);
  const [isPresenting, setIsPresenting] = useState(false);
  const [filesHidden, setFilesHidden] = useState(() => !!isTeacherDemo && readStorage(FILES_HIDDEN_KEY) === '1');
  const toggleFiles = () => {
    writeStorage(FILES_HIDDEN_KEY, filesHidden ? '0' : '1');
    setFilesHidden(!filesHidden);
  };
  const [aiPanelWidth, setAiPanelWidth] = useState<number | null>(null); // null = automatic, until dragged
  const aiPanelRef = useRef<HTMLDivElement>(null);
  const aiResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const { emit, on, onConnect, status: wsStatus } = useWebSocket('/api/ws');
  const shared = useSharedFiles();

  // Ctrl+S anywhere saves, instead of opening the browser's own window for saving the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      const id = useWorkspaceStore.getState().activeFileId;
      if (id !== null) shared?.get(id)?.session.save();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shared]);
  const terminalRef = useRef<XTerm | null>(null);
  const aiPanelOpened = useRef(false);
  const startedAt = useRef(0);
  const stoppedAt = useRef(0);
  const outputPresentRef = useRef<HTMLDivElement>(null);
  // Track browser fullscreen state (ESC key or other exit paths)
  useEffect(() => {
    const handler = () => setIsPresenting(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      setLocation('/');
    }
  }, [isLoading, isAuthenticated, setLocation]);

  useEffect(() => {
    if (files) setOpenFiles(files);
  }, [files, setOpenFiles]);

  // Never start with a blank editor: open the first file once the list arrives.
  // Only once per visit, so a file that was just created is not replaced before
  // the next refetch lists it.
  const initialFileOpened = useRef(false);
  useEffect(() => {
    // Assigned prompts are stored as files too, but they belong to the chat, not the editor.
    const programs = files?.filter(f => !f.filename.endsWith('.prompt'));
    if (initialFileOpened.current || !programs?.length) return;
    initialFileOpened.current = true;
    if (programs.some(f => f.id === activeFileId)) return;
    const last = isTeacherDemo ? Number(readStorage(LAST_FILE_KEY)) : 0;
    setActiveFile((programs.find(f => f.id === last) ?? programs[0]).id);
  }, [files, activeFileId, setActiveFile, isTeacherDemo]);

  // After a reload the teacher continues with the same program, not with another one.
  useEffect(() => {
    if (isTeacherDemo && activeFileId !== null) writeStorage(LAST_FILE_KEY, String(activeFileId));
  }, [isTeacherDemo, activeFileId]);

  useEffect(() => {
    if (!user?.id) return;
    const rejoin = () => { emit('join-room', { room: user.id }); refetchSheets(); };
    rejoin();
    const cleanup = onConnect(rejoin);
    return () => { cleanup(); };
  }, [user?.id, emit, onConnect, refetchSheets]);

  // The teacher's view follows the file the student has in front of them.
  useEffect(() => {
    if (activeFileId === null) return;
    const tell = () => emit('active-file', { fileId: activeFileId });
    tell();
    const cleanup = onConnect(tell);
    return () => { cleanup(); };
  }, [activeFileId, emit, onConnect]);

  const attention = useConsoleAttention(() => setShowConsole(true));
  useEffect(() => {
    const cleanup = listen(
      (data) => {
        terminalRef.current?.write(data);
        setConsoleHasOutput(true);
        attention.output(data);
      },
      (exitCode) => {
        const msg = exitCode === -1
          ? `\r\n\x1b[33m${t('ui.stopped')}\x1b[0m\r\n`
          : `\r\n\x1b[${exitCode === 0 ? '32' : '31'}m${t('ui.exited', { code: exitCode })}\x1b[0m\r\n`;
        terminalRef.current?.write(msg);
        setConsoleHasOutput(true);
        attention.ended(exitCode);
      },
      () => {
        // Clear again: the rest of an older run may have arrived since the click, and another
        // tab of this student shows the run as well. (As text, so it keeps its place in the output.)
        terminalRef.current?.write('\x1bc');
        setConsoleHasOutput(false);
        attention.started();
        resetDisplay();
      }
    );
    return cleanup;
  }, [listen, resetDisplay, attention.output, attention.ended, attention.started]);

  useEffect(() => {
    const off1 = on('admin-joined', () => setTeacherViewing(true));
    const off2 = on('admin-left', () => setTeacherViewing(false));
    // The teacher changed a file that is not open here: Run needs its new text.
    const off3 = on('file-saved', (msg: Record<string, unknown>) => {
      if (useWorkspaceStore.getState().liveText[msg.fileId as number] !== undefined) return;
      queryClient.invalidateQueries({ queryKey: getListFilesQueryKey({}) });
    });
    const offCredits = on('credits-changed', () => refetchProfile());
    const off5 = on('ai-mode-changed', (msg: Record<string, unknown>) => setPendingModeChange((msg.mode as string) || 'updated'));
    const off6 = on('cheatsheet-updated', () => refetchSheets());
    const offImages = on('images-changed', imagesChanged);
    const off7 = on('session-terminated', (msg: Record<string, unknown>) => {
      setSessionTerminatedReason((msg.reason as string) || 'kicked');
    });
    return () => { off1(); off2(); off3(); off5(); off6(); off7(); offCredits(); offImages(); };
  }, [on, queryClient, refetchSheets, refetchProfile]);

  if (isLoading) {
    return <div className="h-dvh w-full flex items-center justify-center bg-background text-muted-foreground">{t('workspace.loading')}</div>;
  }
  if (!isAuthenticated) return null;

  if (sessionTerminatedReason) {
    const isPaused = sessionTerminatedReason === 'paused';
    return (
      <div className="h-dvh w-full flex items-center justify-center bg-background px-4">
        <div className="p-8 rounded-2xl bg-card border shadow-lg text-center max-w-sm w-full">
          <div className="w-14 h-14 rounded-full bg-destructive/10 flex items-center justify-center mx-auto mb-4">
            <Hand className="w-7 h-7 text-destructive" />
          </div>
          <h2 className="text-xl font-bold mb-2">
            {isPaused ? t('workspace.session_paused_title') : t('workspace.session_ended_title')}
          </h2>
          <p className="text-muted-foreground mb-6">
            {isPaused
              ? t('workspace.session_paused_desc')
              : t('workspace.session_ended_desc')}
          </p>
          <Button
            onClick={async () => {
              forgetDrafts(shared);
              await fetch('/api/auth/student-logout', { method: 'POST', credentials: 'include' });
              window.location.href = '/';
            }}
            variant="outline"
            className="w-full rounded-xl"
          >
            <LogOut className="w-4 h-4 mr-2" /> {t('workspace.back_to_login')}
          </Button>
        </div>
      </div>
    );
  }


  const handleLogout = async () => {
    // Logging out deletes what only this browser has, so never do that behind the child's back.
    const delivered = await (shared?.deliver() ?? true);
    if (!delivered && !window.confirm(t('ui.logout_unsaved'))) return;
    forgetDrafts(shared);
    await fetch('/api/auth/student-logout', { method: 'POST', credentials: 'include' });
    window.location.href = '/';
  };

  const handleAiPanelResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    aiResizeRef.current = { startX: e.clientX, startWidth: aiPanelRef.current?.offsetWidth ?? 320 };
    const onMove = (e: MouseEvent) => {
      if (!aiResizeRef.current) return;
      const delta = aiResizeRef.current.startX - e.clientX;
      setAiPanelWidth(Math.max(220, Math.min(window.innerWidth * 0.55, aiResizeRef.current.startWidth + delta)));
    };
    const onUp = () => {
      aiResizeRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  /** Teacher workspace: put the library text back into one file. */
  const handleResetFile = async (file: ProjectFile) => {
    try {
      // Typing that arrives after the reset would be added to the library text.
      if (shared && !await shared.deliver(file.id)) throw new Error('offline');
      const updated = await resetFile.mutateAsync({ id: file.id });
      await queryClient.cancelQueries({ queryKey: getListFilesQueryKey({}) });
      queryClient.setQueryData<ProjectFile[]>(getListFilesQueryKey({}), old => old?.map(f => f.id === file.id ? updated : f));
      toast({ title: t('sidebar.reset_done'), description: file.filename });
    } catch {
      toast({ title: t('ui.error'), description: t('sidebar.reset_error'), variant: 'destructive' });
    }
  };

  const handleSave = () => {
    if (activeFileId) shared?.get(activeFileId)?.session.save();
  };

  const handleRun = () => {
    if (!activeFileId || !files) return;
    const activeFile = files.find(f => f.id === activeFileId);
    if (!activeFile) return;
    if (Date.now() - stoppedAt.current < DOUBLE_CLICK_MS) return;
    startedAt.current = Date.now();
    const toRun = (f: ProjectFile) => ({ filename: f.filename, content: liveText[f.id] ?? f.content });
    const { files: allFiles, left } = filesForRun(
      toRun(activeFile),
      files.filter(f => f.id !== activeFile.id && !f.filename.endsWith('.prompt')).map(toRun),
    );
    if (left.length) toast({ title: t('ui.files_left_out'), description: left.join(', ') });
    terminalRef.current?.reset();
    setConsoleHasOutput(false);
    setShowConsole(false); // Console starts hidden; show it explicitly when needed
    resetDisplay();        // Clears display content → switches to console-only mode
    runCode(allFiles, activeFile.filename);
    // The answer to input() goes to the program, not to the button that was just clicked.
    terminalRef.current?.focus();
  };

  const handleStop = () => {
    if (Date.now() - startedAt.current < DOUBLE_CLICK_MS) return;
    stoppedAt.current = Date.now();
    stopCode();
  };

  const handleHelp = () => {
    helpReq.mutate({ data: { message: t('ui.help_message') } }, {
      onSuccess: () => {
        emit('help-requested', { message: t('ui.help_message') });
        toast({ title: t('ui.help_sent'), description: t('ui.help_sent_desc') });
      }
    });
  };

  const handlePresent = () => {
    outputPresentRef.current?.requestFullscreen();
  };

  const activeFile = files?.find(f => f.id === activeFileId);
  const isDirty = activeFileId ? !!unsaved[activeFileId] : false;
  const isChatMode = aiConfig?.mode === 'chat';
  const isAiEnabled = !!aiConfig && aiConfig.mode !== 'off';
  const aiCredits = (profile as Record<string, unknown> | undefined)?.aiCredits as number | undefined;
  const showAiPanel = isAiEnabled && isAiChatOpen && fullscreenPanel === null;
  // Once opened, the panel only gets hidden: closing it must not lose the conversation.
  if (showAiPanel) aiPanelOpened.current = true;

  // First AI contact of the day: the teacher just switched an AI mode on, or the student
  // opens a workspace where one is already set. Pure Python lessons never show it.
  const showPrivacyCheck = privacyCheck.isDue && isAiMode(pendingModeChange ?? aiConfig?.mode);

  // Visual mode: pylearn display events have arrived — show output renderer above terminal
  const isVisualMode = hasDisplayContent;

  // ── Output column ──
  // The terminal is always mounted (never unmounted) so xterm preserves its scroll
  // buffer even when the console sub-panel is toggled or hidden.
  const outputColumn = (
    <div className="h-full flex flex-col rounded-xl overflow-hidden shadow-sm bg-card">

      {/* ── Output header ── */}
      <div className={PANEL_HEADER}>
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Monitor className="w-4 h-4" />
          <span>{t('workspace.output_label')}</span>
          {isRunning && <span className="text-green-300 animate-pulse text-xs ml-1">{t('workspace.running')}</span>}
        </div>
        {/* Buttons only appear when there is visual output to act on */}
        {isVisualMode && (
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm"
              onClick={() => setShowConsole(prev => !prev)}
              className={PANEL_HEADER_BTN}>
              {showConsole
                ? <><ChevronDown className="w-3 h-3" /> {t('workspace.hide_console')}</>
                : <><ChevronUp className="w-3 h-3" /> {t('workspace.show_console')}</>
              }
            </Button>
            <Button variant="ghost" size="sm"
              onClick={handlePresent}
              className={PANEL_HEADER_BTN}>
              <Maximize2 className="w-3 h-3" /> {t('workspace.present')}
            </Button>
          </div>
        )}
      </div>

      {/* ── Content area ── */}
      <div className="flex-1 overflow-hidden flex flex-col min-h-0">

        {/* Visual output renderer — only shown when pylearn events have arrived */}
        {isVisualMode && (
          <div ref={outputPresentRef} className="relative flex-1 overflow-hidden min-h-0">
            <OutputPanel
              displayMessages={displayMessages}
              adventureState={adventureState}
              hasAdventureContent={hasAdventureContent}
              isRunning={isRunning}
              onInput={sendInput}
              onClear={resetDisplay}
            />
            {/* Exit button — shown only during browser fullscreen (ESC also works) */}
            {isPresenting && (
              <button
                onClick={() => document.exitFullscreen()}
                className="absolute top-4 right-4 z-50 flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-white bg-black/40 hover:bg-black/60 border border-white/20 backdrop-blur-sm transition-colors"
              >
                <Minimize2 className="w-4 h-4" /> {t('workspace.exit_present')}
              </button>
            )}
          </div>
        )}

        {/* Console sub-label — thin bar between output and terminal in visual+console mode */}
        {isVisualMode && showConsole && (
          <div className="px-3 py-1 flex items-center gap-1.5 shrink-0 bg-primary/80 text-primary-foreground/80 text-xs font-medium">
            <TerminalIcon className="w-3 h-3" />
            {t('ui.console')}
          </div>
        )}

        {/* Terminal — always mounted; height controlled by mode so xterm state is preserved */}
        <div className={`relative bg-[#f0fdf4] ${
          !isVisualMode
            ? 'flex-1'                  // console-only: fills entire column
            : showConsole
              ? 'h-40 shrink-0'         // visual + console visible: fixed strip
              : 'h-0 overflow-hidden'   // visual + console hidden: collapsed
        }`}>
          {/* Empty state — only in console-only mode before any output */}
          {!isVisualMode && !consoleHasOutput && !isRunning && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6 pointer-events-none">
              <TerminalIcon className="w-10 h-10 text-green-400" />
              <p className="text-sm font-medium text-green-700">{t('workspace.console_empty_title')}</p>
              <p className="text-xs text-green-600/70 max-w-[220px] leading-relaxed">
                {t('workspace.console_empty_desc')}
              </p>
            </div>
          )}
          <Terminal terminalRef={terminalRef} onInput={sendInput} />
        </div>

      </div>
    </div>
  );

  return (
    <div className="h-dvh w-full flex flex-col bg-[hsl(185,25%,94%)] overflow-hidden font-sans">
      {/* ── App header ── */}
      <header className="h-14 border-b border-primary/20 flex items-center justify-between px-4 shrink-0 shadow-sm relative z-10" style={{ background: 'linear-gradient(to right, hsl(185, 50%, 93%), white)' }}>
        <div className="flex items-center gap-4">
          {isTeacherDemo && (
            <Button variant="ghost" size="sm" onClick={() => setLocation('/admin')} className="rounded-xl text-muted-foreground shrink-0">
              <ArrowLeft className="w-4 h-4 mr-1" /> {t('ui.dashboard')}
            </Button>
          )}
          {isTeacherDemo && (
            <Button variant="outline" size="sm" onClick={toggleFiles} title={t('workspace.files_toggle_hint')} className="rounded-xl shrink-0">
              {filesHidden
                ? <><PanelLeftOpen className="w-4 h-4" /> {t(isChatMode ? 'workspace.show_prompts' : 'workspace.show_files')}</>
                : <><PanelLeftClose className="w-4 h-4" /> {t(isChatMode ? 'workspace.hide_prompts' : 'workspace.hide_files')}</>}
            </Button>
          )}
          <div className="flex items-center gap-2">
            <Logo className="w-7 h-7 text-primary" />
            <div className="font-display font-bold text-lg text-primary tracking-tight">PyLearn</div>
            <span className="text-[10px] text-muted-foreground font-mono">{APP_VERSION}</span>
          </div>
          <div className="w-px h-5 bg-border" />
          <div className="flex items-center gap-1.5">
            <div className="w-7 h-7 rounded-full bg-primary flex items-center justify-center text-primary-foreground text-xs font-bold shrink-0">
              {((profile?.firstName ?? (user as { firstName?: string } | null)?.firstName ?? 'S')[0] ?? 'S').toUpperCase()}
            </div>
            <span className="font-semibold text-sm text-foreground">
              {[profile?.firstName ?? (user as { firstName?: string } | null)?.firstName, profile?.lastName ?? (user as { lastName?: string } | null)?.lastName].filter(Boolean).join(' ') || t('ui.student')}
            </span>
            {wsStatus === 'connected' ? (
              <Wifi size={14} className="text-green-500" aria-label={t('ui.connected')}><title>{t('ui.connected')}</title></Wifi>
            ) : (
              <WifiOff size={14} className="text-red-400 animate-pulse" aria-label={t('ui.connecting')}><title>{t('ui.connecting')}</title></WifiOff>
            )}
          </div>
          {teacherViewing && (
            <div className="px-3 py-1 rounded-full bg-accent/20 text-accent-foreground text-xs font-bold flex items-center gap-2 animate-pulse">
              <span className="w-2 h-2 rounded-full bg-accent" />
              {t('workspace.teacher_viewing')}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {activeSheets.map(sheet => (
            <Button
              key={sheet.id}
              variant="outline"
              size="sm"
              onClick={() => window.open(`/cheatsheet/${sheet.id}`, `cheatsheet-${sheet.id}`, 'width=800,height=700,resizable=yes,scrollbars=yes')}
              className="rounded-xl border-primary/40 text-primary hover:bg-primary/10"
            >
              <Info className="w-4 h-4 mr-1.5" />{sheet.title}
            </Button>
          ))}

          {!isTeacherDemo && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleHelp}
              disabled={helpReq.isPending}
              className="rounded-xl border-accent text-accent hover:bg-accent hover:text-accent-foreground"
            >
              <Hand className="w-4 h-4 mr-2" /> {t('workspace.need_help')}
            </Button>
          )}

          {!isChatMode && isAiEnabled && (
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleAiChat}
              className={`rounded-xl ${isAiChatOpen ? 'bg-primary/10 text-primary' : ''}`}
            >
              <MessageSquare className="w-4 h-4" />
            </Button>
          )}

          <div className="w-px h-6 bg-border mx-1" />

          {!isTeacherDemo && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleLogout}
              className="rounded-xl text-muted-foreground hover:text-destructive"
              title={t('common.logout')}
            >
              <LogOut className="w-4 h-4" />
            </Button>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-hidden flex p-2 gap-2">
        {isChatMode && (
          /* ── Chat Mode Layout ── */
          <div className="flex-1 overflow-hidden">
            <PanelGroup direction="horizontal">
              {!filesHidden && (
                <Panel id="prompts-panel" order={1} defaultSize={15} minSize={10} maxSize={25}>
                  <Sidebar
                    aiMode="chat"
                    library={isTeacherDemo ? library : undefined}
                    onResetFile={handleResetFile}
                    onPromptSelect={(content) => setPendingPrompt(content)}
                  />
                </Panel>
              )}
              {!filesHidden && (
                <PanelResizeHandle className="w-2 bg-transparent hover:bg-primary/20 transition-colors rounded-full" />
              )}
              <Panel id="chat-panel" order={2} defaultSize={filesHidden ? 100 : 85}>
                <AiChatPanel
                  credits={aiCredits}
                  onCreditUsed={() => refetchProfile()}
                  initialPrompt={pendingPrompt ?? undefined}
                  onPromptConsumed={() => setPendingPrompt(null)}
                />
              </Panel>
            </PanelGroup>
          </div>
        )}
        {(
          /* ── Normal Coding Layout: Sidebar | Code | Output ──
             Stays mounted in chat mode, so the console and a running program are still there afterwards. */
          <>
            <div className={isChatMode ? 'hidden' : 'flex-1 overflow-hidden'}>
              <PanelGroup direction="horizontal">
                {/* Sidebar */}
                {!filesHidden && (
                  <Panel id="files-panel" order={1} defaultSize={18} minSize={10} maxSize={25}>
                    <div className="h-full rounded-xl overflow-hidden shadow-sm">
                      <Sidebar
                        onFileSelect={() => {}}
                        aiMode={aiConfig?.mode}
                        canShareImages={isTeacherDemo}
                        library={isTeacherDemo ? library : undefined}
                        onResetFile={handleResetFile}
                      />
                    </div>
                  </Panel>
                )}
                {!filesHidden && (
                  <PanelResizeHandle className="w-2 bg-transparent hover:bg-primary/20 transition-colors rounded-full" />
                )}

                {/* Main: Code | Output split */}
                <Panel id="main-panel" order={2} defaultSize={filesHidden ? 100 : 82}>
                  <PanelGroup direction="horizontal">

                    {/* Code Editor — hidden when code is fullscreened */}
                    <Panel id="code-panel" defaultSize={50} minSize={25}>
                      <div className="@container h-full flex flex-col bg-card rounded-xl overflow-hidden shadow-sm">
                        <div className={PANEL_HEADER}>
                          <div className="flex items-center gap-2 min-w-0">
                            <Code className="w-4 h-4 shrink-0" />
                            <span className="text-sm font-medium">{t('workspace.source_code')}</span>
                            {activeFile && (
                              <span className="text-primary-foreground/60 text-xs truncate">
                                {activeFile.filename}
                                {isDirty ? <span className="ml-1">•</span> : <span className="ml-1 text-green-300">✓</span>}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0 ml-2">
                            {!isChatMode && (
                              <>
                                <Button variant="ghost" size="sm"
                                  onClick={() => undoInActiveFile(shared, 'undo')}
                                  className={PANEL_HEADER_BTN}
                                  title={t('ui.undo')}>
                                  <Undo2 className="w-3 h-3" />
                                </Button>
                                <Button variant="ghost" size="sm"
                                  onClick={() => undoInActiveFile(shared, 'redo')}
                                  className={PANEL_HEADER_BTN}
                                  title={t('ui.redo')}>
                                  <Redo2 className="w-3 h-3" />
                                </Button>
                                <div className="w-px h-4 bg-white/20 mx-0.5" />
                                <Button variant="ghost" size="sm"
                                  onClick={handleSave}
                                  disabled={!isDirty}
                                  className={PANEL_HEADER_BTN}
                                  title={t('workspace.save')}
                                  aria-label={t('workspace.save')}>
                                  <Save className="w-3 h-3" /> <span className="hidden @md:inline">{t('workspace.save')}</span>
                                </Button>
                                {isRunning ? (
                                  <Button key="stop" size="sm" onClick={handleStop}
                                    className="h-6 px-2 text-[11px] gap-1 bg-red-500 hover:bg-red-600 text-white border-0">
                                    <Square className="w-3 h-3" /> {t('workspace.stop')}
                                  </Button>
                                ) : (
                                  <Button key="run" size="sm" onClick={handleRun}
                                    disabled={!activeFileId}
                                    className="h-6 px-2 text-[11px] gap-1 bg-green-500 hover:bg-green-600 text-white border-0">
                                    <Play className="w-3 h-3" /> {t('workspace.run')}
                                  </Button>
                                )}
                                <div className="w-px h-4 bg-white/20 mx-0.5" />
                              </>
                            )}
                            {fullscreenPanel === 'code' ? (
                              <Button variant="ghost" size="sm" onClick={() => setFullscreenPanel(null)}
                                className={PANEL_HEADER_BTN} title={t('workspace.exit_fullscreen')} aria-label={t('workspace.exit_fullscreen')}>
                                <Minimize2 className="w-3 h-3" />
                              </Button>
                            ) : (
                              <Button variant="ghost" size="sm" onClick={() => setFullscreenPanel('code')}
                                className={PANEL_HEADER_BTN} title={t('workspace.fullscreen')} aria-label={t('workspace.fullscreen')}>
                                <Maximize2 className="w-3 h-3" />
                              </Button>
                            )}
                          </div>
                        </div>
                        <div className="flex-1 overflow-hidden">
                          <EditorPanel shared={shared} />
                        </div>
                      </div>
                    </Panel>

                    <PanelResizeHandle className={`w-2 bg-transparent hover:bg-primary/20 transition-colors rounded-full ${fullscreenPanel === 'code' ? 'hidden!' : ''}`} />

                    {/* Output column — hidden when code is fullscreened, but the console keeps its text */}
                    <Panel id="output-column" defaultSize={50} minSize={20} className={fullscreenPanel === 'code' ? 'hidden!' : undefined}>
                      {outputColumn}
                    </Panel>

                  </PanelGroup>
                </Panel>
              </PanelGroup>
            </div>

            {/* AI Panel */}
            {aiPanelOpened.current && isAiEnabled && (
              <div className={showAiPanel && !isChatMode ? 'flex shrink-0' : 'hidden'}>
                <div
                  className="w-2 bg-transparent hover:bg-primary/20 transition-colors cursor-col-resize shrink-0 rounded-full"
                  onMouseDown={handleAiPanelResizeStart}
                />
                <div ref={aiPanelRef} style={{ width: aiPanelWidth ?? 'clamp(240px, 22vw, 320px)' }} className="overflow-hidden rounded-xl shadow-sm">
                  <AiPanel shared={shared} credits={aiCredits} mode={aiConfig?.mode} onCreditUsed={() => refetchProfile()} />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Daily privacy check: replaces the mode change notice below when both are due */}
      {showPrivacyCheck && (
        <AiPrivacyCheck
          onDone={() => { privacyCheck.acknowledge(); setPendingModeChange(null); refetchAiConfig(); }}
        />
      )}

      {/* AI mode change notification overlay */}
      {pendingModeChange && !showPrivacyCheck && (() => {
        const modeLabel =
          pendingModeChange === 'chat' ? t('workspace.mode_chat') :
          pendingModeChange === 'agent' ? t('workspace.mode_agent') :
          pendingModeChange === 'suggestion' ? t('workspace.mode_suggest') :
          pendingModeChange === 'off' ? t('workspace.mode_off') :
          pendingModeChange;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
            <div className="p-8 rounded-2xl bg-card border shadow-lg text-center max-w-sm w-full">
              <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-4">
                <MessageSquare className="w-7 h-7 text-primary" />
              </div>
              <h2 className="text-xl font-bold mb-2">{t('workspace.mode_changed_title')}</h2>
              <p className="text-muted-foreground mb-6">
                {t('workspace.mode_changed_desc', { mode: modeLabel })}
              </p>
              <Button
                onClick={() => { setPendingModeChange(null); refetchAiConfig(); }}
                className="w-full rounded-xl"
              >
                {t('common.confirm')}
              </Button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
