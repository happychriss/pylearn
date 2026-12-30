import React, { useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowRight, EyeOff, Lock, TriangleAlert, UserX } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import './AiPrivacyCheck.css';

const FEEDBACK_MS = 1600;

const CARDS = [
  { id: 'card1', allowed: false, mono: false },
  { id: 'card2', allowed: true, mono: true },
  { id: 'card3', allowed: false, mono: true },
] as const;

const RULES = [
  { id: 'rule1', Icon: EyeOff, color: 'text-[#7fe3ea]' },
  { id: 'rule2', Icon: UserX, color: 'text-[#ff8a6b]' },
  { id: 'rule3', Icon: Lock, color: 'text-[#f5a524]' },
] as const;

/**
 * Privacy reminder window with a three-card quiz, shown before a student's first contact
 * with the AI each day. The workspace stays visible behind it, so nobody is startled.
 * The continue button always works: the quiz is optional.
 */
export function AiPrivacyCheck({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<boolean[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // An element in browser fullscreen would cover the check while it holds the focus.
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);

  const finished = index >= CARDS.length;
  const card = CARDS[Math.min(index, CARDS.length - 1)];
  const showFeedback = !finished && results.length > index;
  const wasCorrect = results[index];
  const score = results.filter(Boolean).length;

  const answer = (saysAllowed: boolean) => {
    if (finished || showFeedback) return;
    setResults([...results, saysAllowed === card.allowed]);
    timerRef.current = setTimeout(() => setIndex((i) => i + 1), FEEDBACK_MS);
  };

  const answerButton = 'h-12 rounded-xl font-display font-extrabold text-base transition hover:brightness-110 motion-safe:hover:-translate-y-0.5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-white';

  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[99] bg-slate-900/35" />
        <DialogPrimitive.Content
          ref={contentRef}
          tabIndex={-1}
          // Focus the dialog, not a button, so a student who is typing does not press one by accident.
          onOpenAutoFocus={(e) => { e.preventDefault(); contentRef.current?.focus(); }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className="aipc-pop fixed left-1/2 top-1/2 z-[100] -translate-x-1/2 -translate-y-1/2 flex w-[min(900px,calc(100vw-32px))] max-h-[calc(100dvh-32px)] overflow-hidden rounded-3xl border border-[#24405c] bg-[#0b1726] text-[#f2f5ff] font-sans shadow-2xl outline-none"
        >
          {/* Background: perspective grid and radar */}
          <div aria-hidden="true" className="absolute inset-0 overflow-hidden pointer-events-none">
            <div className="aipc-grid absolute -left-[200px] -right-[200px] -bottom-10 h-[260px] opacity-25" />
            <svg width="560" height="560" viewBox="0 0 760 760" className="absolute -right-[130px] -top-[120px]">
              <g fill="none" stroke="#24405c" strokeWidth="2">
                <circle cx="380" cy="380" r="370" />
                <circle cx="380" cy="380" r="270" />
                <circle cx="380" cy="380" r="170" />
              </g>
              <g className="aipc-sweep"><path d="M380 380 L380 10 A370 370 0 0 1 640 117 Z" fill="#3fc4cf" opacity=".2" /></g>
              <circle cx="560" cy="250" r="6" fill="#f5a524" />
              <circle cx="250" cy="520" r="5" fill="#f5a524" />
              <circle cx="470" cy="600" r="4" fill="#7fe3ea" />
            </svg>
          </div>

          <div className="relative w-full overflow-y-auto p-5 sm:p-7 grid md:grid-cols-[minmax(0,1fr)_minmax(0,370px)] gap-6 md:gap-8 items-center">
            {/* Left: the message */}
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2.5 font-mono font-semibold text-[13px] tracking-[.14em] text-[#f5a524]">
                <TriangleAlert className="aipc-blink w-[18px] h-[18px]" aria-hidden="true" />
                {t('ai_privacy.alarm')}
              </div>
              <DialogPrimitive.Title className="aipc-glitch aipc-neon font-display font-black text-[clamp(34px,5vw,50px)] leading-[.95] tracking-[-0.025em] text-white">
                {t('ai_privacy.title_1')}<br />{t('ai_privacy.title_2')}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-base leading-[1.45] text-[#c4cbe0]">
                {t('ai_privacy.intro')} <b className="text-white">{t('ai_privacy.intro_bold')}</b>
              </DialogPrimitive.Description>
              <div className="flex flex-col gap-2">
                {RULES.map(({ id, Icon, color }) => (
                  <div key={id} className="px-3.5 py-2.5 rounded-xl bg-[#10223a] border border-[#24405c] flex items-center gap-3">
                    <Icon className={`w-6 h-6 shrink-0 ${color}`} strokeWidth={1.8} aria-hidden="true" />
                    <div>
                      <div className="font-display font-extrabold text-base leading-tight">{t(`ai_privacy.${id}_title`)}</div>
                      <div className="text-[13px] leading-snug text-[#a9b2cc]">{t(`ai_privacy.${id}_text`)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Right: the quiz */}
            <div className="flex flex-col gap-3">
              <div className="rounded-2xl bg-[#102338] border-2 border-[#f5a524] shadow-[0_0_40px_rgba(245,165,36,.25)] p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <div className="font-mono font-semibold text-xs tracking-[.12em] text-[#ffc865]">{t('ai_privacy.quiz_label')}</div>
                  <div className="flex gap-1.5" aria-hidden="true">
                    {CARDS.map((c, k) => (
                      <div key={c.id} className={`w-7 h-2 rounded ${
                        k < results.length ? (results[k] ? 'bg-[#3fc4cf]' : 'bg-[#ff8a6b]') : k === index ? 'bg-white' : 'bg-[#24405c]'
                      }`} />
                    ))}
                  </div>
                </div>

                {finished ? (
                  <div role="status" className="aipc-pop flex flex-col items-center text-center gap-2.5 py-4">
                    <div className="aipc-neon font-display font-black text-[52px] leading-none text-white">{score}/{CARDS.length}</div>
                    <div className="font-display font-extrabold text-xl">
                      {score === CARDS.length ? t('ai_privacy.result_perfect') : t('ai_privacy.result_almost')}
                    </div>
                    <p className="text-sm leading-[1.45] text-[#c4cbe0]">{t('ai_privacy.rule_of_thumb')}</p>
                    <button type="button" onClick={() => { setIndex(0); setResults([]); }}
                      className="p-2 text-sm text-[#7fe3ea] underline">
                      {t('ai_privacy.again')}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="font-display font-extrabold text-xl leading-[1.15]">{t('ai_privacy.question')}</div>
                    <div key={card.id} className="aipc-pop min-h-20 rounded-xl bg-white text-[#0b1020] px-4 py-3 flex flex-col justify-center gap-1 -rotate-[1.5deg]">
                      <div className="text-[11px] font-bold tracking-[.1em] text-[#5d6584]">{t(`ai_privacy.${card.id}_kind`)}</div>
                      <div className={`font-bold text-[17px] leading-[1.25] break-words ${card.mono ? 'font-mono' : ''}`}>{t(`ai_privacy.${card.id}_text`)}</div>
                    </div>
                    {/* Fixed height so the buttons do not jump when the feedback appears */}
                    <div role="status" className="min-h-[58px]">
                      {showFeedback && (
                        <div className={`aipc-pop rounded-xl px-3 py-2 text-sm leading-[1.4] font-medium ${
                          wasCorrect ? 'bg-[#0c3a3f] text-[#9ff7fc]' : 'bg-[#3a2410] text-[#ffd28a]'
                        }`}>
                          <b>{wasCorrect ? t('ai_privacy.correct') : t('ai_privacy.wrong')}</b> {t(`ai_privacy.${card.id}_why`)}
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <button type="button" onClick={() => answer(true)} className={`${answerButton} bg-[#3fc4cf] text-[#04161a]`}>{t('ai_privacy.allow')}</button>
                      <button type="button" onClick={() => answer(false)} className={`${answerButton} bg-[#f5a524] text-[#2a1800]`}>{t('ai_privacy.keep_out')}</button>
                    </div>
                  </>
                )}
              </div>

              <button type="button" onClick={onDone}
                className={`h-[52px] shrink-0 rounded-xl font-display font-black text-lg flex items-center justify-center gap-2.5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-white ${
                  finished ? 'aipc-ready bg-[#f5a524] text-[#2a1800]' : 'bg-[#17314c] text-[#e6f6f7] hover:bg-[#1e3f61]'
                }`}>
                {t('ai_privacy.go')} <ArrowRight className="w-5 h-5" strokeWidth={2.6} aria-hidden="true" />
              </button>
              <div className="text-center text-[13px] text-[#a9b2cc]">{t('ai_privacy.unsure')}</div>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
