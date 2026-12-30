import { useCallback, useEffect, useRef, useState } from 'react';
import { useWebSocket } from './use-websocket';

export interface DisplayMessage {
  mime: string;
  data: unknown;
  id?: string;
  append?: boolean;
  /** Client-side React key, stable while older messages are trimmed off the list. */
  key?: number;
}

let nextDisplayKey = 1;

export interface SpriteState {
  x: number;
  y: number;
  duration?: number; // seconds — only set on move events, cleared on show
  size?: number;     // virtual units (0–500); undefined = default
  fromX?: number;   // previous x before a move — drives CSS transition
  fromY?: number;   // previous y before a move — drives CSS transition
}

export interface TextState {
  text: string;
  x: number;
  y: number;
  size: number;
  color: string;
  background: string | null;
}

export interface AdventureMessage {
  text: string;
  color?: string;
  size?: number;
  background?: string;
}

export interface AdventureState {
  background: string | null;
  sprites: Record<string, SpriteState>;
  texts: Record<string, TextState>;
  messages: AdventureMessage[];
  question: AdventureMessage | null;
  generation: number; // increments on every resetState — forces SpriteElement remount
}

// Keep the DOM small on older classroom laptops: a `say()` or `show()` inside a
// long loop would otherwise add thousands of nodes / Plotly charts.
const MAX_STORY_MESSAGES = 200;
const MAX_DISPLAY_MESSAGES = 50;

const MAX_SCENE_ITEMS = 300; // figures or labels with different names

/** Put one item into the scene; when there are too many, the oldest one goes. */
function withItem<T>(items: Record<string, T>, name: string, item: T): Record<string, T> {
  const next = { ...items, [name]: item };
  if (!(name in items) && Object.keys(next).length > MAX_SCENE_ITEMS) delete next[Object.keys(next)[0]];
  return next;
}

const INITIAL_ADVENTURE: AdventureState = {
  background: null,
  sprites: {},
  texts: {},
  messages: [],
  question: null,
  generation: 0,
};

export function useDisplayEvents(filterUserId?: string) {
  const [displayMessages, setDisplayMessages] = useState<DisplayMessage[]>([]);
  const [adventureState, setAdventureState] = useState<AdventureState>(INITIAL_ADVENTURE);
  const [hasNewEvent, setHasNewEvent] = useState(false);
  const activeTabRef = useRef<string>('code');
  const filterUserIdRef = useRef(filterUserId);
  const { on } = useWebSocket('/api/ws');

  useEffect(() => {
    filterUserIdRef.current = filterUserId;
    setDisplayMessages([]);
    setAdventureState(INITIAL_ADVENTURE);
    setHasNewEvent(false);
  }, [filterUserId]);

  useEffect(() => {
    const cleanup = on('display-event', (msg: Record<string, unknown>) => {
      if (filterUserIdRef.current && msg.userId !== filterUserIdRef.current) return;

      const event = msg.event as DisplayMessage;
      if (typeof event?.mime !== 'string' || event.data === null || event.data === undefined) return;

      if (activeTabRef.current !== 'output') {
        setHasNewEvent(true);
      }

      // Scene events update adventure state
      if (event.mime === 'application/vnd.pylearn.scene+json') {
        const data = event.data as Record<string, unknown>;
        switch (data.type) {
          case 'scene':
            setAdventureState((prev) => ({
              ...prev,
              background: String(data.name ?? ''),
              sprites: {},   // clear sprites — each scene starts with a fresh cast
              messages: [],
              question: null,
              // texts intentionally preserved — HUD labels (score, etc.) survive scene transitions
            }));
            break;
          case 'show':
            setAdventureState((prev) => ({
              ...prev,
              sprites: withItem(prev.sprites, String(data.sprite), {
                x: data.x as number,
                y: data.y as number,
                size: data.size as number | undefined,
              }),
            }));
            break;
          case 'move':
            setAdventureState((prev) => {
              const existing = prev.sprites[data.sprite as string];
              return {
                ...prev,
                sprites: withItem(prev.sprites, String(data.sprite), {
                  x: data.x as number,
                  y: data.y as number,
                  duration: (data.duration as number) || 0,
                  size: existing?.size,
                  fromX: existing?.x,
                  fromY: existing?.y,
                }),
              };
            });
            break;
          case 'hide': {
            setAdventureState((prev) => {
              const next = { ...prev.sprites };
              delete next[data.sprite as string];
              return { ...prev, sprites: next };
            });
            break;
          }
          case 'say':
            setAdventureState((prev) => ({
              ...prev,
              messages: [...prev.messages, {
                text: String(data.text ?? ''),
                color: data.color as string | undefined,
                size: data.size as number | undefined,
                background: data.background as string | undefined,
              }].slice(-MAX_STORY_MESSAGES),
            }));
            break;
          case 'ask':
            setAdventureState((prev) => ({
              ...prev,
              question: {
                text: String(data.prompt ?? ''),
                color: data.color as string | undefined,
                size: data.size as number | undefined,
                background: data.background as string | undefined,
              },
            }));
            break;
          case 'ask_done':
            // The program got its answer — hide the question box.
            setAdventureState((prev) => ({ ...prev, question: null }));
            break;
          case 'show_text': {
            const name = String(data.name);
            setAdventureState((prev) => {
              const existing = prev.texts[name];
              const merged: TextState = {
                text: String(data.text ?? ''),
                x: (data.x as number | undefined) ?? existing?.x ?? 0,
                y: (data.y as number | undefined) ?? existing?.y ?? 0,
                size: (data.size as number | undefined) ?? existing?.size ?? 20,
                color: (data.color as string | undefined) ?? existing?.color ?? 'white',
                background: data.background !== undefined
                  ? (data.background as string | null)
                  : (existing?.background ?? null),
              };
              return { ...prev, texts: withItem(prev.texts, name, merged) };
            });
            break;
          }
          case 'clear_text': {
            const name = data.name as string | undefined;
            setAdventureState((prev) => {
              if (!name) return { ...prev, texts: {} };
              const next = { ...prev.texts };
              delete next[name];
              return { ...prev, texts: next };
            });
            break;
          }
        }
        return; // Scene events don't go to display message list
      }

      // All other display messages go to the output list
      setDisplayMessages((prev) => {
        // If the message has an ID, update existing message with same ID
        if (event.id) {
          const existingIdx = prev.findIndex((m) => m.id === event.id);
          if (existingIdx !== -1 && !event.append) {
            const updated = [...prev];
            updated[existingIdx] = { ...event, key: prev[existingIdx].key };
            return updated;
          }
        }
        return [...prev, { ...event, key: nextDisplayKey++ }].slice(-MAX_DISPLAY_MESSAGES);
      });
    });

    return () => { cleanup(); };
  }, [on]);

  const setActiveTab = useCallback((tab: string) => {
    activeTabRef.current = tab;
  }, []);

  const clearNewEvent = useCallback(() => {
    setHasNewEvent(false);
  }, []);

  // Called on program exit: clears only the active question so the input field
  // disappears, but keeps the rest of the scene (background, sprites, messages) visible.
  const clearQuestion = useCallback(() => {
    setAdventureState(prev => ({ ...prev, question: null }));
  }, []);

  const generationRef = useRef(0);
  const resetState = useCallback(() => {
    generationRef.current += 1;
    const gen = generationRef.current;
    setDisplayMessages([]);
    setAdventureState({ ...INITIAL_ADVENTURE, generation: gen });
  }, []);

  const hasAdventureContent = !!(
    adventureState.background ||
    Object.keys(adventureState.sprites).length > 0 ||
    Object.keys(adventureState.texts).length > 0 ||
    adventureState.messages.length > 0 ||
    adventureState.question
  );

  const hasDisplayContent = displayMessages.length > 0 || hasAdventureContent;

  return {
    displayMessages,
    adventureState,
    hasNewEvent,
    hasDisplayContent,
    hasAdventureContent,
    clearNewEvent,
    clearQuestion,
    resetState,
    setActiveTab,
  };
}
