import React from 'react';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

interface Props {
  children: React.ReactNode;
  /** Shown instead of the part that failed. Without it: a full page with a reload button. */
  fallback?: React.ReactNode;
}

/** A mistake in one part of the page must not turn the whole page white. */
export class ErrorBoundary extends React.Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: unknown) { console.error('[page] a part of the page failed:', error); }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="h-dvh w-full flex flex-col items-center justify-center gap-4 bg-background px-6 text-center">
        <h1 className="text-xl font-bold">{t('ui.page_failed')}</h1>
        <p className="text-muted-foreground max-w-sm">{t('ui.page_failed_desc')}</p>
        <Button onClick={() => window.location.reload()} className="rounded-xl">{t('ui.reload')}</Button>
      </div>
    );
  }
}
