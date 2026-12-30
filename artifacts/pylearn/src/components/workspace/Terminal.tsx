import React, { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { fitFontSize } from '@/lib/fit-font';

const FONT_FAMILY = '"JetBrains Mono", "Fira Code", "Cascadia Code", monospace';
const FONT_SIZE = 13;
const SCROLLBACK = 1000;
// Reserved by the fit addon (default scrollbar width in xterm.js).
const FIT_ADDON_SCROLLBAR_WIDTH = 14;
const REFIT_INTERVAL_MS = 150;
const MAX_TRACKED_LINE_LENGTH = 300;

/** Lengths of the printed lines, with automatically wrapped rows joined again. */
function printedLineLengths(xterm: XTerm): number[] {
  const buffer = xterm.buffer.active;
  const lengths: number[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const length = line.translateToString(true).length;
    if (line.isWrapped && lengths.length > 0) {
      lengths[lengths.length - 1] += length;
    } else {
      lengths.push(length);
    }
  }
  return lengths;
}

function charWidthRatio(): number {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return 0.6;
  context.font = `100px ${FONT_FAMILY}`;
  return context.measureText('M').width / 100 || 0.6;
}

/**
 * Keys in the console. False: not for the program. Children expect to copy and paste, and keys that
 * only a real terminal understands would freeze the program (Ctrl+S), leave it hanging in the
 * background (Ctrl+Z) or put invisible characters into an answer (arrows).
 */
function isForProgram(e: KeyboardEvent, xterm: XTerm): boolean {
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === 'c') return !xterm.hasSelection() && !e.metaKey; // the browser copies; otherwise stop the program
    return key === 'd';
  }
  if (e.shiftKey && /^(PageUp|PageDown|Home|End)$/.test(e.key)) return true; // xterm scrolls
  return !/^(Arrow|Page|Home$|End$|Insert$|Delete$|Escape$|F\d)/.test(e.key);
}

interface TerminalProps {
  onInput?: (data: string) => void;
  terminalRef?: React.MutableRefObject<XTerm | null>;
  readOnly?: boolean;
}

export function Terminal({ onInput, terminalRef, readOnly = false }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const xterm = new XTerm({
      theme: {
        background: '#f0fdf4',
        foreground: '#14532d',
        cursor: readOnly ? '#00000000' : '#15803d',
        selectionBackground: '#86efac',
        selectionForeground: '#14532d',
        black: '#1c1917',
        red: '#dc2626',
        green: '#16a34a',
        yellow: '#b45309',
        blue: '#1d4ed8',
        magenta: '#7c3aed',
        cyan: '#0e7490',
        white: '#374151',
        brightBlack: '#6b7280',
        brightRed: '#ef4444',
        brightGreen: '#22c55e',
        brightYellow: '#d97706',
        brightBlue: '#3b82f6',
        brightMagenta: '#8b5cf6',
        brightCyan: '#06b6d4',
        brightWhite: '#111827',
      },
      fontFamily: FONT_FAMILY,
      fontSize: FONT_SIZE,
      lineHeight: 1.4,
      cursorBlink: !readOnly,
      disableStdin: readOnly,
      scrollback: SCROLLBACK,
      convertEol: true,
    });

    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(containerRef.current);
    fitAddon.fit();

    // Keep the font just small enough that printed lines fit without wrapping (small laptop screens).
    const lineLengths = new Set<number>();
    let refitTimer: ReturnType<typeof setTimeout> | undefined;

    const applyFit = () => {
      const width = (containerRef.current?.clientWidth ?? 0) - FIT_ADDON_SCROLLBAR_WIDTH;
      if (width <= 0) return;
      const size = fitFontSize(lineLengths, width, charWidthRatio(), FONT_SIZE);
      if (size !== xterm.options.fontSize) xterm.options.fontSize = size;
      fitAddon.fit();
    };

    const refit = () => {
      refitTimer = undefined;
      // Once the buffer is full, lines drop out at the top. Keep their lengths then,
      // so the size does not jump while a program prints a lot.
      if (xterm.buffer.active.length < xterm.rows + SCROLLBACK) lineLengths.clear();
      for (const length of printedLineLengths(xterm)) {
        if (length <= MAX_TRACKED_LINE_LENGTH) lineLengths.add(length);
      }
      applyFit();
    };
    const writeListener = xterm.onWriteParsed(() => {
      refitTimer ??= setTimeout(refit, REFIT_INTERVAL_MS);
    });

    xterm.attachCustomKeyEventHandler((e) => isForProgram(e, xterm));
    if (!readOnly && onInput) {
      xterm.onData((data) => onInput(data));
    }

    xtermRef.current = xterm;
    fitAddonRef.current = fitAddon;
    if (terminalRef) terminalRef.current = xterm;

    const observer = new ResizeObserver(() => {
      try { applyFit(); } catch { /* ignore */ }
    });
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      clearTimeout(refitTimer);
      writeListener.dispose();
      xterm.dispose();
      xtermRef.current = null;
      if (terminalRef) terminalRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="h-full w-full"
      style={{ padding: '4px' }}
    />
  );
}
