import React, { useEffect, useRef, useState, useCallback } from 'react';
import { t } from '@/lib/i18n';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import Plotly from 'plotly.js-basic-dist-min';
import { useAuth } from '@workspace/auth-web';
import { Image, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { findImage, imageUrl, IMAGES_CHANGED, type UploadedImage } from '@/lib/image-names';
import { getSessionType } from '@/lib/session-type';
import type { DisplayMessage, AdventureState, SpriteState } from '@/hooks/use-display-events';

// ---------------------------------------------------------------------------
// Renderer Registry
// ---------------------------------------------------------------------------

interface RendererProps {
  data: unknown;
  mime?: string;
}

// -- Plotly Renderer --

// Plotly 3 dropped the old string form of `title` ("title": "My Chart") — it is
// silently ignored. Older student code, the docs and AI suggestions still use it,
// so convert string titles (layout + axes) to the { text } form.
function normalizeTitles(layout: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...layout };
  for (const [key, value] of Object.entries(out)) {
    if (key === 'title' && typeof value === 'string') {
      out.title = { text: value };
    } else if (/^[xy]axis\d*$/.test(key) && value && typeof value === 'object') {
      const axis = value as Record<string, unknown>;
      if (typeof axis.title === 'string') out[key] = { ...axis, title: { text: axis.title } };
    }
  }
  return out;
}

// A drawing or chart the browser cannot show, usually because of an odd number in the program.
const RENDER_FAILED = <p className="p-3 text-sm text-red-700">{t('ui.render_failed')}</p>;

function PlotlyRenderer({ data }: RendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const plotData = data as { data?: Plotly.Data[]; layout?: Partial<Plotly.Layout> };
    const layout = normalizeTitles((plotData.layout ?? {}) as Record<string, unknown>) as Partial<Plotly.Layout>;

    Plotly.newPlot(
      container,
      plotData.data ?? [],
      {
        ...layout,
        // The chart sits on a white card (see render wrapper), so use a light theme:
        // dark text on white keeps the title, legend, and axis labels readable. A dark
        // theme here made the legend/title near-white on white — i.e. "all light grey".
        paper_bgcolor: 'white',
        plot_bgcolor: 'white',
        font: { color: '#0f172a' },
        legend: { font: { color: '#0f172a' }, ...(layout.legend ?? {}) },
        margin: { t: 40, r: 20, b: 40, l: 50, ...(layout.margin ?? {}) },
        // Long names under the bars get the room they need.
        xaxis: { automargin: true, ...(layout.xaxis ?? {}) },
        yaxis: { automargin: true, ...(layout.yaxis ?? {}) },
      },
      { displayModeBar: false }
    );

    // The panel changes its width without the window doing so, e.g. when the AI panel opens.
    let width = container.clientWidth;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === 0 || container.clientWidth === width) return;
      width = container.clientWidth;
      void Plotly.Plots.resize(container);
    });
    observer.observe(container);
    return () => { observer.disconnect(); Plotly.purge(container); };
  }, [data]);

  return <div ref={containerRef} className="w-full min-h-[300px]" />;
}

// -- Canvas Renderer (Turtle graphics) --

function CanvasRenderer({ data }: RendererProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasData = (data ?? {}) as { commands: Array<Record<string, unknown>>; width: number; height: number };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvasData.width || 600;
    const h = canvasData.height || 400;
    canvas.width = w;
    canvas.height = h;

    // Default background: white, like standard Python turtle. The default pen is
    // black, so a dark default made a first `t.forward(100)` invisible.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    for (const cmd of canvasData.commands || []) {
      switch (cmd.cmd) {
        case 'bgcolor':
          ctx.fillStyle = cmd.color as string;
          ctx.fillRect(0, 0, w, h);
          break;

        case 'line':
          ctx.beginPath();
          ctx.moveTo(cmd.x1 as number, cmd.y1 as number);
          ctx.lineTo(cmd.x2 as number, cmd.y2 as number);
          ctx.strokeStyle = cmd.color as string || '#000';
          ctx.lineWidth = cmd.width as number || 2;
          ctx.lineCap = 'round';
          ctx.stroke();
          break;

        case 'circle': {
          ctx.beginPath();
          ctx.arc(cmd.cx as number, cmd.cy as number, Math.max(0, Number(cmd.r) || 0), 0, Math.PI * 2);
          if (cmd.fill) {
            ctx.fillStyle = cmd.color as string || '#000';
            ctx.fill();
          } else {
            ctx.strokeStyle = cmd.color as string || '#000';
            ctx.lineWidth = cmd.width as number || 2;
            ctx.stroke();
          }
          break;
        }

        case 'path': {
          // A run of connected turtle lines, sent as one point list to keep the
          // payload small: [[x, y], [x, y], ...]
          const pts = cmd.points as Array<[number, number]>;
          if (pts && pts.length > 1) {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.strokeStyle = cmd.color as string || '#000';
            ctx.lineWidth = cmd.width as number || 2;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke();
          }
          break;
        }

        case 'polygon': {
          const pts = cmd.points as Array<{ x: number; y: number }>;
          if (pts && pts.length > 2) {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
            ctx.closePath();
            ctx.fillStyle = cmd.color as string || '#000';
            ctx.fill();
          }
          break;
        }

        case 'rect':
          if (cmd.fill) {
            ctx.fillStyle = cmd.color as string || '#000';
            ctx.fillRect(cmd.x as number, cmd.y as number, cmd.w as number, cmd.h as number);
          } else {
            ctx.strokeStyle = cmd.color as string || '#000';
            ctx.lineWidth = cmd.width as number || 2;
            ctx.strokeRect(cmd.x as number, cmd.y as number, cmd.w as number, cmd.h as number);
          }
          break;

        case 'text': {
          ctx.fillStyle = cmd.color as string || '#000';
          const weight = cmd.weight ? `${cmd.weight} ` : '';
          const family = (cmd.family as string) || 'monospace';
          ctx.font = `${weight}${cmd.size || 16}px ${family}, sans-serif`;
          const align = cmd.align as string;
          ctx.textAlign = align === 'center' || align === 'right' ? align : 'left';
          ctx.fillText(cmd.text as string, cmd.x as number, cmd.y as number);
          ctx.textAlign = 'left';
          break;
        }

        case 'clear':
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          break;
      }
    }
  }, [data]);

  return (
    <div className="flex justify-center p-2">
      <canvas
        ref={canvasRef}
        width={canvasData.width || 600}
        height={canvasData.height || 400}
        className="rounded-lg border border-white/10 max-w-full"
        style={{ imageRendering: 'auto' }}
      />
    </div>
  );
}

// -- Image Renderer --

function ImageRenderer({ data, mime }: RendererProps) {
  const type = mime && mime.startsWith('image/') ? mime : 'image/png';
  const raw = String(data ?? '');
  // display(svg_string, mime="image/svg+xml") sends raw SVG markup, not base64.
  const src = type === 'image/svg+xml' && raw.trimStart().startsWith('<')
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`
    : `data:${type};base64,${raw}`;
  return (
    <div className="flex justify-center p-2">
      <img src={src} alt="Output" className="max-w-full max-h-[400px] rounded-lg border border-white/10" />
    </div>
  );
}

// -- HTML Renderer --

function HtmlRenderer({ data }: RendererProps) {
  // Student programs can emit text/html display events (by printing the display
  // marker), and these also render in the teacher's monitor view — so the content
  // is untrusted. Use srcDoc with an empty sandbox: opaque origin + scripts
  // disabled (no allow-same-origin, no allow-scripts), the safest combination.
  // Trade-off: we can't measure cross-origin content height, so use a fixed,
  // scrollable box instead of auto-resize.
  const srcDoc = `<!DOCTYPE html>
    <html><head><style>
      body { margin: 8px; font-family: system-ui, sans-serif; color: #0f172a; background: transparent; font-size: 14px; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }
      th { background: #f1f5f9; font-weight: 600; }
      tr:nth-child(even) { background: #f8fafc; }
    </style></head><body>${data as string}</body></html>`;

  return (
    <iframe
      sandbox=""
      srcDoc={srcDoc}
      className="w-full h-[300px] bg-transparent border-0 rounded"
    />
  );
}

// -- Text Renderer --

function TextRenderer({ data }: RendererProps) {
  return (
    <pre className="text-sm text-slate-800 whitespace-pre-wrap p-3 font-mono">
      {String(data)}
    </pre>
  );
}

// -- Renderer lookup --

function getRenderer(mime: string): React.FC<RendererProps> {
  if (mime === 'application/vnd.plotly+json') return PlotlyRenderer;
  if (mime === 'application/vnd.pylearn.canvas+json') return CanvasRenderer;
  if (mime.startsWith('image/')) return ImageRenderer;
  if (mime === 'text/html') return HtmlRenderer;
  return TextRenderer;
}

// ---------------------------------------------------------------------------
// Adventure Scene Renderer (extracted from AdventurePanel)
// ---------------------------------------------------------------------------

const BUILT_IN_BACKGROUNDS: Record<string, string> = {
  forest: 'linear-gradient(180deg, #1a3a1a 0%, #0d260d 40%, #2d5a27 70%, #1a4a1a 100%)',
  cave: 'linear-gradient(180deg, #1a1a2e 0%, #16213e 40%, #0f3460 70%, #1a1a2e 100%)',
  village: 'linear-gradient(180deg, #87CEEB 0%, #87CEEB 40%, #8B9556 70%, #6B8E23 100%)',
  dungeon: 'linear-gradient(180deg, #0a0a0a 0%, #1a1a1a 40%, #2a1a0a 70%, #0a0a0a 100%)',
};

interface SceneRendererProps {
  adventureState: AdventureState;
  overrideUserId?: string;
  onInput?: (data: string) => void;
}

const VIRTUAL_SIZE = 500;
const DEFAULT_SPRITE_SIZE = 80;

// ---------------------------------------------------------------------------
// Sprite Element — handles CSS transition with two-phase mount
// ---------------------------------------------------------------------------

interface SpriteElementProps {
  name: string;
  pos: SpriteState;
  sx: (v: number) => number; // used for image sizing only
  effectiveUserId: string | undefined;
  images: UploadedImage[];
}

function SpriteElement({ name, pos, sx, effectiveUserId, images }: SpriteElementProps) {
  // Mount at fromX/fromY so the browser paints the start position before the transition fires.
  // If there's no fromX/fromY (show event), just render at x/y with no animation.
  const [renderX, setRenderX] = useState(pos.fromX ?? pos.x);
  const [renderY, setRenderY] = useState(pos.fromY ?? pos.y);
  const [transition, setTransition] = useState<string | undefined>(undefined);
  const transitionClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (transitionClearRef.current) clearTimeout(transitionClearRef.current);

    if (pos.fromX !== undefined && pos.fromY !== undefined) {
      // Phase 1: ensure element is at the from-position (already true on first mount; needed for
      // subsequent moves when the element may have drifted). React bails out if values unchanged.
      setRenderX(pos.fromX);
      setRenderY(pos.fromY);
      setTransition(undefined);
      // Phase 2: next animation frame — browser has painted at fromX/fromY, so CSS transition works
      const raf = requestAnimationFrame(() => {
        setRenderX(pos.x);
        setRenderY(pos.y);
        if (pos.duration) {
          setTransition(`left ${pos.duration}s ease-in-out, top ${pos.duration}s ease-in-out`);
          // Clear transition after animation completes so container resizes don't re-trigger it
          transitionClearRef.current = setTimeout(
            () => setTransition(undefined),
            pos.duration * 1000 + 100,
          );
        }
      });
      return () => {
        cancelAnimationFrame(raf);
        if (transitionClearRef.current) clearTimeout(transitionClearRef.current);
      };
    } else {
      // show event — immediate placement, no animation
      setRenderX(pos.x);
      setRenderY(pos.y);
      setTransition(undefined);
      return undefined;
    }
  }, [pos.x, pos.y, pos.fromX, pos.fromY, pos.duration]);

  const uploadedSprite = findImage(images, name);

  // Use percentage-based positioning so container resizes don't affect the active CSS transition.
  // Pixel-based positions change when containerSize updates (ResizeObserver), which would
  // re-trigger the transition and cause spurious y-direction animation.
  const leftPct = `${(renderX / VIRTUAL_SIZE) * 100}%`;
  const topPct  = `${(renderY / VIRTUAL_SIZE) * 100}%`;

  return (
    <div
      className="absolute"
      style={{ left: leftPct, top: topPct, transition }}
    >
      {uploadedSprite ? (
        <img
          src={imageUrl(effectiveUserId, uploadedSprite)}
          alt={name}
          className="object-contain drop-shadow-lg"
          style={pos.size === undefined
            ? { maxWidth: sx(DEFAULT_SPRITE_SIZE), maxHeight: sx(DEFAULT_SPRITE_SIZE) }
            // With a size, small pictures grow to it as well.
            : { width: sx(pos.size), height: sx(pos.size), objectPosition: 'left top' }}
        />
      ) : (
        <div className="bg-white/20 backdrop-blur-sm rounded-lg px-3 py-2 text-white text-sm border border-white/30 shadow-lg">
          {name}
        </div>
      )}
    </div>
  );
}

function SceneRenderer({ adventureState, overrideUserId, onInput }: SceneRendererProps) {
  const { user } = useAuth();
  const effectiveUserId = overrideUserId || user?.id;
  const [images, setImages] = useState<UploadedImage[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: VIRTUAL_SIZE, height: VIRTUAL_SIZE });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) setContainerSize({ width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const sx = (v: number) => (v / VIRTUAL_SIZE) * containerSize.width;
  const sy = (v: number) => (v / VIRTUAL_SIZE) * containerSize.height;

  const fetchImages = async () => {
    try {
      const url = overrideUserId
        ? `/api/adventure/images?userId=${encodeURIComponent(overrideUserId)}`
        : '/api/adventure/images';
      const res = await fetch(url, {
        credentials: 'include',
        headers: { 'X-Session-Type': getSessionType() },
      });
      if (res.ok) {
        const data = await res.json();
        setImages(data);
      }
    } catch {}
  };

  // Again on every run and after every upload, so a new picture shows without a reload.
  useEffect(() => {
    fetchImages();
    window.addEventListener(IMAGES_CHANGED, fetchImages);
    return () => window.removeEventListener(IMAGES_CHANGED, fetchImages);
  }, [adventureState.generation, overrideUserId]);

  // A background nobody knows yet: maybe the picture is new. Asked once per name, because a
  // program can change the scene many times a second.
  const askedFor = useRef(new Set<string>());
  useEffect(() => {
    const bg = adventureState.background;
    if (!bg || BUILT_IN_BACKGROUNDS[bg.toLowerCase().trim()] || findImage(images, bg) || askedFor.current.has(bg)) return;
    askedFor.current.add(bg);
    fetchImages();
  }, [adventureState.background, images]);

  const getBackgroundStyle = (): React.CSSProperties => {
    const bg = adventureState.background;
    if (!bg) return { background: 'linear-gradient(180deg, #1e293b 0%, #0f172a 100%)' };

    const bgLower = bg.toLowerCase();
    const uploadedMatch = findImage(images, bg);

    if (uploadedMatch) {
      return {
        backgroundImage: `url("${imageUrl(effectiveUserId, uploadedMatch)}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      };
    }

    if (BUILT_IN_BACKGROUNDS[bgLower.trim()]) {
      return { background: BUILT_IN_BACKGROUNDS[bgLower.trim()] };
    }

    return { background: 'linear-gradient(180deg, #1e293b 0%, #0f172a 100%)' };
  };

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const [msgFadeTop, setMsgFadeTop] = useState(false);
  const immersiveInputRef = useRef<HTMLInputElement>(null);
  const [inputValue, setInputValue] = useState('');

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [adventureState.messages]);

  // Clear fade when messages are reset (scene change)
  useEffect(() => {
    if (adventureState.messages.length === 0) setMsgFadeTop(false);
  }, [adventureState.messages.length]);

  useEffect(() => {
    // Never pull somebody out of the program they are typing.
    if (adventureState.question && !document.activeElement?.closest('.monaco-editor')) {
      immersiveInputRef.current?.focus();
    }
  }, [adventureState.question]);

  const handleImmersiveSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    // Empty answers are allowed: "Press Enter to continue" is a common pattern.
    if (!onInput) return;
    // A typed answer is always sent (the program may wait on a plain input()); an
    // empty Enter only when the scene is really asking something.
    if (!inputValue && !adventureState.question) return;
    onInput(inputValue + '\r');
    setInputValue('');
  }, [onInput, inputValue, adventureState.question]);

  // Labels at the top (a score) stay readable: the story starts below them.
  const storyTop = Math.min(containerSize.height * 0.35, Math.max(0, ...Object.values(adventureState.texts)
    .filter((label) => label.y < 80)
    .map((label) => sy(label.y) + label.size * 1.5 + 4)));

  return (
    <div ref={containerRef} className="h-full relative overflow-hidden" style={getBackgroundStyle()}>
      {/* Background / scene label — top-left badge, hidden once story messages appear */}
      {adventureState.background && adventureState.messages.length === 0 && Object.keys(adventureState.texts).length === 0 && (
        <div className="absolute top-3 left-3 z-10">
          <span className="bg-black/40 backdrop-blur-sm text-white/80 text-xs px-2.5 py-1 rounded-full border border-white/10">
            {adventureState.background}
          </span>
        </div>
      )}

      {/* Sprites — key includes generation so components remount on each new run */}
      {Object.entries(adventureState.sprites).map(([name, pos]) => (
        <SpriteElement
          key={`${name}-${adventureState.generation}`}
          name={name}
          pos={pos}
          sx={sx}
          effectiveUserId={effectiveUserId}
          images={images}
        />
      ))}

      {/* Text labels */}
      {Object.entries(adventureState.texts).map(([name, t]) => (
        <div
          key={name}
          className="absolute z-20 pointer-events-none"
          style={{
            left: sx(t.x),
            top: sy(t.y),
            fontSize: t.size,
            color: t.color,
            background: t.background ?? undefined,
            padding: t.background ? '2px 8px' : undefined,
            borderRadius: t.background ? 4 : undefined,
            fontWeight: 'bold',
            textShadow: t.background ? undefined : '0 1px 4px rgba(0,0,0,0.8)',
            whiteSpace: 'pre',
          }}
        >
          {t.text}
        </div>
      ))}

      {/* Story messages (say) — top overlay, scrolls to latest */}
      {adventureState.messages.length > 0 && (
        <div className="absolute left-0 right-0 z-10 p-3" style={{ top: storyTop }}>
          <div
            ref={messagesScrollRef}
            className="rounded-xl px-4 py-3 max-h-48 overflow-y-auto space-y-1"
            onScroll={() => setMsgFadeTop((messagesScrollRef.current?.scrollTop ?? 0) > 0)}
            style={{
              background: 'rgba(10, 15, 30, 0.65)',
              backdropFilter: 'blur(12px)',
              border: '1px solid rgba(255,255,255,0.1)',
              ...(msgFadeTop && {
                maskImage: 'linear-gradient(to top, black 75%, transparent 100%)',
                WebkitMaskImage: 'linear-gradient(to top, black 75%, transparent 100%)',
              }),
            }}
          >
            {adventureState.messages.map((msg, i) => (
              <p
                key={i}
                className={`leading-relaxed${i > 0 ? ' mt-1.5' : ''}`}
                style={{
                  fontSize: msg.size ? `${msg.size}px` : '1rem',
                  color: msg.color ?? 'rgba(255,255,255,0.9)',
                  background: msg.background ?? undefined,
                  padding: msg.background ? '2px 6px' : undefined,
                  borderRadius: msg.background ? '4px' : undefined,
                }}
              >{msg.text}</p>
            ))}
            <div ref={messagesEndRef} />
          </div>
        </div>
      )}

      {/* Question + Input — bottom overlay */}
      {adventureState.question && (
        <div className="absolute bottom-0 left-0 right-0 z-20 flex flex-col gap-2 p-3 pb-4">
          <div className="rounded-xl px-4 py-3"
            style={{
              background: adventureState.question.background ?? 'rgba(30, 60, 100, 0.60)',
              backdropFilter: 'blur(12px)',
              border: '1px solid rgba(100,160,255,0.2)',
            }}>
            <p className="leading-relaxed"
              style={{
                fontSize: adventureState.question.size ? `${adventureState.question.size}px` : '1rem',
                color: adventureState.question.color ?? '#bfdbfe',
              }}
            >{adventureState.question.text}</p>
          </div>
          {/* A watching teacher sees the question but cannot answer it. */}
          {onInput && <form onSubmit={handleImmersiveSubmit}>
            <div className="rounded-xl overflow-hidden"
              style={{ background: 'rgba(10, 15, 30, 0.55)', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.15)' }}>
              <input
                ref={immersiveInputRef}
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder={t('ui.answer_ph')}
                className="w-full bg-transparent px-4 py-2.5 text-sm text-white/90 placeholder:text-white/30 outline-none"
                autoComplete="off"
              />
            </div>
          </form>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Output Panel (main export)
// ---------------------------------------------------------------------------

interface OutputPanelProps {
  displayMessages: DisplayMessage[];
  adventureState: AdventureState;
  hasAdventureContent: boolean;
  isRunning?: boolean;
  overrideUserId?: string;
  onInput?: (data: string) => void;
  onClear?: () => void;
}

export function OutputPanel({
  displayMessages,
  adventureState,
  hasAdventureContent,
  isRunning,
  overrideUserId,
  onInput,
  onClear,
}: OutputPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasContent = displayMessages.length > 0 || hasAdventureContent;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [displayMessages.length]);

  // If adventure is active (has background/sprites/messages), show scene renderer
  // plus any display messages above it
  if (hasAdventureContent) {
    return (
      <div className="h-full flex flex-col">
        {/* Display messages above adventure (if any) */}
        {displayMessages.length > 0 && (
          <div className="border-b border-green-100 overflow-auto max-h-[40%] bg-[#f0fdf4]">
            <div className="p-3 space-y-3">
              {displayMessages.map((msg, i) => {
                const Renderer = getRenderer(msg.mime);
                return (
                  <div key={msg.key ?? msg.id ?? i} className="rounded-lg overflow-hidden bg-white border border-green-100 shadow-sm">
                    <ErrorBoundary key={String(msg.key)} fallback={RENDER_FAILED}><Renderer data={msg.data} mime={msg.mime} /></ErrorBoundary>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {/* Adventure scene takes the rest */}
        <div className="flex-1 overflow-hidden">
          <ErrorBoundary key={adventureState.generation} fallback={RENDER_FAILED}>
            <SceneRenderer
              adventureState={adventureState}
              overrideUserId={overrideUserId}
              onInput={onInput}
            />
          </ErrorBoundary>
        </div>
      </div>
    );
  }

  // No adventure content — show display messages or empty state
  if (!hasContent) {
    return (
      <div className="h-full flex items-center justify-center bg-[#f0fdf4]">
        {isRunning ? (
          <div className="text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-full border-2 border-green-200 border-t-green-500 animate-spin" />
            <p className="text-base font-medium text-green-700">{t('ui.running')}</p>
            <p className="text-sm text-green-600/70 max-w-xs">{t('ui.running_hint')}</p>
          </div>
        ) : (
          <div className="text-center text-green-700/60 space-y-3">
            <Image className="w-12 h-12 mx-auto opacity-40" />
            <p className="text-base font-medium">{t('ui.output')}</p>
            <p className="text-sm max-w-xs">
              {t('ui.output_hint')}
            </p>
            <p className="text-xs opacity-50 mt-2">
              <code className="bg-green-100 px-1.5 py-0.5 rounded">import pylearn</code>
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-[#f0fdf4]">
      {/* Header with clear button */}
      {onClear && (
        <div className="flex items-center justify-end px-3 py-1 border-b border-green-200">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClear}
            className="h-6 text-xs text-green-700/50 hover:text-green-700"
          >
            <Trash2 className="w-3 h-3 mr-1" /> {t('ui.clear')}
          </Button>
        </div>
      )}
      {/* Scrollable display messages */}
      <div ref={scrollRef} className="flex-1 overflow-auto p-3 space-y-3">
        {displayMessages.map((msg, i) => {
          const Renderer = getRenderer(msg.mime);
          return (
            <div key={msg.key ?? msg.id ?? i} className="rounded-lg overflow-hidden bg-white border border-green-100 shadow-sm">
              <ErrorBoundary fallback={RENDER_FAILED}><Renderer data={msg.data} mime={msg.mime} /></ErrorBoundary>
            </div>
          );
        })}
      </div>
    </div>
  );
}
