import React, { useState } from 'react';
import { Copy, Check } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslation } from '@/lib/i18n';

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const { t } = useTranslation();
  const handleCopy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button onClick={handleCopy} className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors py-0.5 px-1 rounded hover:bg-muted ml-auto">
      {copied ? <><Check className="w-3 h-3 text-green-500" />{t('ai_panel.copied')}</> : <><Copy className="w-3 h-3" />{t('ai_panel.copy')}</>}
    </button>
  );
}

/** An answer of the AI, the same in the panel and in the chat. */
export function AiMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        code: ({ children, className }) => {
          const code = String(children).replace(/\n$/, '');
          const isBlock = className?.startsWith('language-') || String(children).includes('\n');
          return isBlock
            ? <span className="block mt-1 mb-1"><code className="block bg-background/60 rounded-t p-2 overflow-x-auto text-xs font-mono whitespace-pre">{code}</code><span className="bg-background/40 rounded-b border-t border-border/30 flex"><CopyButton text={code} /></span></span>
            : <code className="bg-background/60 rounded px-1 font-mono text-xs">{children}</code>;
        },
        pre: ({ children }) => <>{children}</>,
        h1: ({ children }) => <p className="font-bold mt-2 mb-1">{children}</p>,
        h2: ({ children }) => <p className="font-bold mt-2 mb-1">{children}</p>,
        h3: ({ children }) => <p className="font-semibold mt-2 mb-1">{children}</p>,
        p: ({ children }) => <p className="mb-1 last:mb-0">{children}</p>,
        ul: ({ children }) => <ul className="list-disc list-inside mb-1 space-y-0.5">{children}</ul>,
        ol: ({ children }) => <ol className="list-decimal list-inside mb-1 space-y-0.5">{children}</ol>,
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
