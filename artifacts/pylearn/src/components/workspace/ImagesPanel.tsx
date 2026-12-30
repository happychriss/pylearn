import React, { useEffect, useRef, useState } from 'react';
import { Image, Loader2, Trash2, Upload } from 'lucide-react';
import { Button } from '../ui/button';
import { toast } from '@/hooks/use-toast';
import { getSessionType } from '@/lib/session-type';
import { useTranslation } from '@/lib/i18n';
import { imageCodeName, IMAGES_CHANGED, imagesChanged, MAX_UPLOAD_MB, type UploadedImage } from '@/lib/image-names';

const UPLOAD_ERRORS = ['too_large', 'too_many_pixels', 'not_an_image', 'unsupported', 'broken', 'too_many', 'busy'];

interface ImageGroupProps {
  title: string;
  hint?: string;
  empty: string;
  images: UploadedImage[];
  /** Pictures for everyone instead of the student's own ones. */
  shared?: boolean;
  /** May upload and delete here. */
  editable: boolean;
}

function ImageGroup({ title, hint, empty, images, shared, editable }: ImageGroupProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);

  const url = shared ? '/api/adventure/shared-images' : '/api/adventure/images';
  // The teacher workspace runs as a student account; the shared pictures need the teacher's own login.
  const request = (path: string, init: RequestInit) =>
    fetch(path, { ...init, credentials: 'include', headers: { 'X-Session-Type': shared ? 'admin' : getSessionType() } });

  /** Uploads one picture. Throws an Error with a message for the user. */
  const uploadOne = async (file: File): Promise<UploadedImage> => {
    // Say so at once instead of after minutes of uploading on weak Wi-Fi.
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(t('sidebar.upload_error_too_large'));
    const formData = new FormData();
    formData.append('image', file);
    let res: Response;
    try {
      res = await request(url, { method: 'POST', body: formData, signal: AbortSignal.timeout(3 * 60_000) });
      if (res.ok) return await res.json();
    } catch {
      throw new Error(t('sidebar.network_error'));
    }
    const err = await res.json().catch(() => ({}));
    if (shared && err.code === 'too_many') throw new Error(t('sidebar.upload_error_shared_too_many'));
    throw new Error(t(`sidebar.upload_error_${UPLOAD_ERRORS.includes(err.code) ? err.code : 'failed'}`));
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    const saved: UploadedImage[] = [];
    const failed: string[] = [];
    // One after the other: the server converts one picture at a time anyway.
    for (const [i, file] of files.entries()) {
      setProgress({ current: i + 1, total: files.length });
      try {
        saved.push(await uploadOne(file));
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        failed.push(files.length === 1 ? reason : `${file.name}: ${reason}`);
      }
    }
    setProgress(null);
    if (saved.length > 0) imagesChanged();
    if (failed.length > 0) {
      toast({ title: t('sidebar.upload_fail'), description: failed.join(' '), variant: 'destructive' });
    } else {
      toast({
        title: t('sidebar.upload_success'),
        description: saved.length === 1
          ? t('sidebar.upload_success_desc', { name: imageCodeName(saved[0].filename) })
          : t('sidebar.shared_upload_success_many', { count: saved.length }),
      });
    }
  };

  const handleDelete = async (filename: string) => {
    const question = shared ? 'sidebar.shared_delete_confirm' : 'sidebar.delete_image_confirm';
    if (!confirm(t(question, { filename: imageCodeName(filename) }))) return;
    try {
      const res = await request(`${url}/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      if (res.ok) {
        imagesChanged();
        toast({ title: t('sidebar.deleted'), description: t('sidebar.deleted_desc', { filename }) });
      }
    } catch {}
  };

  return (
    <div data-images={shared ? 'shared' : 'own'}>
      <div className="px-4 pt-3 pb-2 flex items-center justify-between min-h-10">
        <h2 className="text-xs font-bold uppercase tracking-wider text-sidebar-foreground/70" title={hint}>{title}</h2>
        {editable && <>
          <input ref={inputRef} type="file" accept="image/*" multiple={shared} className="hidden" onChange={handleUpload} />
          <div className="flex items-center gap-1">
            {progress && progress.total > 1 && (
              <span className="text-xs text-muted-foreground">{progress.current}/{progress.total}</span>
            )}
            <Button variant="ghost" size="icon" className="w-6 h-6 hover:bg-sidebar-accent" onClick={() => inputRef.current?.click()} disabled={!!progress} title={shared ? t('sidebar.shared_upload') : t('ui.upload_image')}>
              {progress ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            </Button>
          </div>
        </>}
      </div>
      {images.length > 0 ? (
        <div className="px-2 space-y-0.5 max-h-32 overflow-y-auto">
          {images.map(img => (
            <div key={img.filename} className="flex items-center justify-between px-3 py-1 min-h-8 rounded-lg text-sidebar-foreground hover:bg-sidebar-accent group">
              <div className="flex items-center gap-2 overflow-hidden">
                <Image className="w-4 h-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-sm select-text" title={img.filename}>{imageCodeName(img.filename)}</span>
              </div>
              {editable && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="w-6 h-6 opacity-0 [@media(hover:none)]:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/10 hover:text-destructive"
                  aria-label={`${t('common.delete')}: ${imageCodeName(img.filename)}`}
                  onClick={() => handleDelete(img.filename)}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="px-4 text-xs text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

/** The student's own pictures, and the teacher's pictures for everyone. */
export function ImagesPanel({ canShare = false }: { canShare?: boolean }) {
  const { t } = useTranslation();
  const [images, setImages] = useState<UploadedImage[]>([]);

  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const mine = ++latest;
      try {
        const res = await fetch('/api/adventure/images', {
          credentials: 'include',
          headers: { 'X-Session-Type': getSessionType() },
        });
        if (!res.ok) return;
        const list: UploadedImage[] = await res.json();
        if (mine === latest) setImages(list);
      } catch {}
    };
    void load();
    window.addEventListener(IMAGES_CHANGED, load);
    return () => { latest = -1; window.removeEventListener(IMAGES_CHANGED, load); };
  }, []);

  const sharedImages = images.filter(img => img.shared);
  return (
    <div className="border-t border-border shrink-0 pb-3">
      {(canShare || sharedImages.length > 0) && (
        <ImageGroup
          shared
          title={t('sidebar.shared_images')}
          hint={t('sidebar.shared_images_hint')}
          empty={t('sidebar.no_shared_images')}
          images={sharedImages}
          editable={canShare}
        />
      )}
      <ImageGroup
        title={canShare ? t('sidebar.my_images') : t('sidebar.images')}
        empty={t('sidebar.no_images')}
        images={images.filter(img => !img.shared)}
        editable
      />
    </div>
  );
}
