import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';
import { getSessionType } from '@/lib/session-type';
import { ChatMessage } from '@workspace/api-client-react';

export interface ParsedSuggestion {
  file: string;
  newContent: string;
  explanation: string;
}

export interface StreamingMessage extends ChatMessage {
  id: string;
  suggestion?: ParsedSuggestion;
  /** The file the question was about, and its text at that moment: the suggestion is a change of exactly that. */
  about?: { fileId: number; code: string };
}

interface SseTextEvent {
  type: 'text';
  content: string;
}

interface SseSuggestionEvent {
  type: 'suggestion';
  suggestion: ParsedSuggestion | null;  // null = validation failed, show cleanText only
  cleanText: string;
}

interface SseDoneEvent {
  type: 'done';
}

type SseEvent = SseTextEvent | SseSuggestionEvent | SseDoneEvent;

/** Give up when nothing has come for this long, e.g. on a connection that hangs. */
const SILENCE_LIMIT_MS = 90_000;

/** What the child reads instead of an answer. */
function failureText(status: number, code: unknown): string {
  if (code === 'no_credits') return t('ui.chat_no_credits');
  if (code === 'ai_off') return t('ui.chat_off');
  if (code === 'not_configured') return t('ui.chat_not_configured');
  if (status === 401) return t('ui.chat_logged_out');
  return t('ui.chat_error');
}

export function useChatStream() {
  const [messages, setMessages] = useState<StreamingMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  // A second send while an answer is running would cost another credit.
  const sending = useRef(false);
  const request = useRef<AbortController | null>(null);
  // Nobody can read the answer any more, so do not pay for the rest of it.
  useEffect(() => () => request.current?.abort(), []);

  const sendMessage = async (
    content: string, 
    fileContext?: string, 
    filename?: string,
    fileId?: number,
  ) => {
    if (sending.current) return;
    sending.current = true;
    const newMessageId = Date.now().toString();
    const userMsg: StreamingMessage = { id: newMessageId + '-u', role: 'user', content };
    
    setMessages(prev => [...prev, userMsg]);
    setIsStreaming(true);

    const astMsgId = newMessageId + '-a';
    const about = fileId === undefined ? undefined : { fileId, code: fileContext ?? '' };
    setMessages(prev => [...prev, { id: astMsgId, role: 'assistant', content: '', about }]);

    const abort = new AbortController();
    request.current = abort;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const stillAlive = () => {
      clearTimeout(silence);
      silence = setTimeout(() => abort.abort(), SILENCE_LIMIT_MS);
    };
    let failure = t('ui.chat_error');

    try {
      stillAlive();
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', 'X-Session-Type': getSessionType() },
        body: JSON.stringify({
          message: content,
          fileContext,
          filename,
          conversationHistory: messages.map(m => ({ role: m.role, content: m.content }))
        })
      });

      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null) as { code?: unknown } | null;
        failure = failureText(response.status, body?.code);
        throw new Error(`HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let fullContent = '';
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        stillAlive();

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          if (!line.startsWith('data: ') || line.length <= 6) continue;
          
          try {
            const event = JSON.parse(line.slice(6)) as SseEvent;
            
            if (event.type === 'text') {
              fullContent += event.content;
              setMessages(prev => 
                prev.map(m => m.id === astMsgId ? { ...m, content: fullContent } : m)
              );
            } else if (event.type === 'suggestion') {
              setMessages(prev => 
                prev.map(m => m.id === astMsgId ? { 
                  ...m, 
                  content: event.cleanText ?? fullContent,
                  suggestion: event.suggestion ?? undefined
                } : m)
              );
            }
          } catch {
            // Partial JSON line, will be completed in next chunk via buffer
          }
        }
      }

      if (buffer.startsWith('data: ') && buffer.length > 6) {
        try {
          const event = JSON.parse(buffer.slice(6)) as SseEvent;
          if (event.type === 'text') {
            fullContent += event.content;
            setMessages(prev => 
              prev.map(m => m.id === astMsgId ? { ...m, content: fullContent } : m)
            );
          } else if (event.type === 'suggestion') {
            setMessages(prev => 
              prev.map(m => m.id === astMsgId ? { 
                ...m, 
                content: event.cleanText || fullContent,
                suggestion: event.suggestion ?? undefined
              } : m)
            );
          }
        } catch {
          // ignore
        }
      }

    } catch (err) {
      console.error(err);
      setMessages(prev => 
        prev.map(m => m.id === astMsgId ? { ...m, content: failure } : m)
      );
    } finally {
      clearTimeout(silence);
      // After "New chat" another question may already be on its way.
      if (request.current === abort) {
        request.current = null;
        sending.current = false;
        setIsStreaming(false);
      }
    }
  };

  const removeSuggestion = (messageId: string) => {
    setMessages(prev =>
      prev.map(m => m.id === messageId ? { ...m, suggestion: undefined } : m)
    );
  };

  const clearMessages = () => {
    request.current?.abort();
    request.current = null;
    sending.current = false;
    setIsStreaming(false);
    setMessages([]);
  };

  return { messages, sendMessage, isStreaming, removeSuggestion, clearMessages };
}
