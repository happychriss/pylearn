import React, { useState, useRef, useEffect } from 'react';
import { useWorkspaceStore } from '@/store/workspace';
import { useCreateFile, useDeleteFile, type LibraryFile, type ProjectFile } from '@workspace/api-client-react';
import { FileCode, Plus, Trash2, File as FileIcon, Image, Upload, MessageCircle, Loader2, ChevronDown, RotateCcw, Search, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from '../ui/dialog';
import { toast } from '@/hooks/use-toast';
import { shadowedModuleName } from '@/lib/module-names';
import { getSessionType } from '@/lib/session-type';
import { useTranslation } from '@/lib/i18n';
import { imageCodeName, imagesChanged, MAX_UPLOAD_MB, type UploadedImage } from '@/lib/image-names';
import { matchesFileSearch, SHOW_PREFIX, teacherFileSections } from '@/lib/teacher-files';

interface SidebarProps {
  onFileSelect?: () => void;
  aiMode?: string;
  onPromptSelect?: (content: string) => void;
  /** Teacher workspace only: groups the list and offers the original text of library files. */
  library?: LibraryFile[];
  onResetFile?: (file: ProjectFile) => Promise<void>;
}

const UPLOAD_ERRORS = ['too_large', 'too_many_pixels', 'not_an_image', 'unsupported', 'broken', 'too_many', 'busy'];

export function Sidebar({ onFileSelect, aiMode, onPromptSelect, library, onResetFile }: SidebarProps) {
  const { t } = useTranslation();
  const { openFiles, activeFileId, setActiveFile, liveText, unsaved } = useWorkspaceStore();
  const createFile = useCreateFile();
  const deleteFile = useDeleteFile();
  const [newFilename, setNewFilename] = useState('');
  const [createError, setCreateError] = useState('');
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [deletingFileId, setDeletingFileId] = useState<number | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);
  const [pendingFilename, setPendingFilename] = useState<string | null>(null);

  // Clear create spinner once the new file actually appears in the file list
  useEffect(() => {
    if (pendingFilename && openFiles.some(f => f.filename === pendingFilename)) {
      setCreatingFile(false);
      setPendingFilename(null);
    }
  }, [openFiles, pendingFilename]);

  // Clear delete spinner once the file actually disappears from the file list
  useEffect(() => {
    if (deletingFileId !== null && !openFiles.some(f => f.id === deletingFileId)) {
      setDeletingFileId(null);
    }
  }, [openFiles, deletingFileId]);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; filename: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const isSearching = !!library && search.trim() !== '';
  const [resetTarget, setResetTarget] = useState<ProjectFile | null>(null);
  const [images, setImages] = useState<UploadedImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const fetchImages = async () => {
    try {
      const res = await fetch('/api/adventure/images', {
        credentials: 'include',
        headers: { 'X-Session-Type': getSessionType() },
      });
      if (res.ok) setImages(await res.json());
    } catch {}
  };

  useEffect(() => { fetchImages(); }, []);

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Say so at once instead of after minutes of uploading on weak Wi-Fi.
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      toast({ title: t('sidebar.upload_fail'), description: t('sidebar.upload_error_too_large'), variant: 'destructive' });
      e.target.value = '';
      return;
    }
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('image', file);
      const res = await fetch('/api/adventure/images', {
        method: 'POST',
        body: formData,
        credentials: 'include',
        headers: { 'X-Session-Type': getSessionType() },
        signal: AbortSignal.timeout(3 * 60_000),
      });
      if (res.ok) {
        const saved: UploadedImage = await res.json();
        toast({ title: t('sidebar.upload_success'), description: t('sidebar.upload_success_desc', { name: imageCodeName(saved.filename) }) });
        fetchImages();
        imagesChanged();
      } else {
        const err = await res.json().catch(() => ({}));
        const known = UPLOAD_ERRORS.includes(err.code) ? err.code : 'failed';
        toast({ title: t('sidebar.upload_fail'), description: t(`sidebar.upload_error_${known}`), variant: 'destructive' });
      }
    } catch {
      toast({ title: t('sidebar.upload_fail'), description: t('sidebar.network_error'), variant: 'destructive' });
    } finally {
      setUploading(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleDeleteImage = async (filename: string) => {
    if (!confirm(t('sidebar.delete_image_confirm', { filename }))) return;
    try {
      const res = await fetch(`/api/adventure/images/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-Session-Type': getSessionType() },
      });
      if (res.ok) {
        setImages(prev => prev.filter(img => img.filename !== filename));
        imagesChanged();
        toast({ title: t('sidebar.deleted'), description: t('sidebar.deleted_desc', { filename }) });
      }
    } catch {}
  };

  const handleCreate = async () => {
    if (!newFilename) return;
    const name = newFilename.endsWith('.py') ? newFilename : `${newFilename}.py`;

    if (openFiles.some(f => f.filename === name)) {
      setCreateError(t('ui.file_exists', { name }));
      return;
    }
    const shadowed = shadowedModuleName(name);
    if (shadowed) {
      setCreateError(t('ui.file_shadows', { name, module: shadowed }));
      return;
    }
    // Close dialog immediately — spinner row stays until file appears in list
    setIsDialogOpen(false);
    setNewFilename('');
    setCreateError('');
    setSearch(''); // otherwise the new file could be filtered out
    setCreatingFile(true);
    setPendingFilename(name);
    createFile.mutate({ data: { filename: name, content: `${t('ui.new_file')}\n` } }, {
      onSuccess: (file) => {
        setActiveFile(file.id);
        // creatingFile cleared by useEffect when openFiles updates
      },
      onError: () => { setCreatingFile(false); setPendingFilename(null); },
    });
  };

  const renderFile = (file: ProjectFile) => {
    const isDirty = !!unsaved[file.id];
    const isActive = activeFileId === file.id;
    const libraryItem = library?.find(item => item.filename === file.filename);
    const original = libraryItem?.content;
    const isChanged = original !== undefined && (liveText[file.id] ?? file.content) !== original;
    const isPrompt = file.filename.endsWith('.prompt');
    const fullName = isPrompt ? file.filename.replace(/\.prompt$/, '') : file.filename;
    // Under the "To show" heading the prefix only pushes the telling part out of view.
    const displayName = library && (!libraryItem || libraryItem.teacherOnly) ? fullName.replace(SHOW_PREFIX, '') : fullName;

    return (
      <div
        key={file.id}
        onClick={() => {
          if (isPrompt && onPromptSelect) {
            onPromptSelect(file.content);
          } else {
            setActiveFile(file.id);
            onFileSelect?.();
          }
        }}
        className={`flex items-center justify-between ${library ? 'pl-3 pr-1 min-h-8 py-1' : 'px-3 min-h-10 py-1'} rounded-lg cursor-pointer transition-colors group ${
          isActive && !isPrompt
            ? 'bg-primary/10 text-primary font-medium'
            : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
        }`}
      >
        <div className="flex items-center gap-2 overflow-hidden">
          {isPrompt ? (
            <MessageCircle className="w-4 h-4 shrink-0 text-accent" />
          ) : (
            <FileCode className={`w-4 h-4 shrink-0 ${isActive ? 'text-primary' : 'text-muted-foreground'}`} />
          )}
          <span className="truncate text-sm" title={fullName}>{displayName}</span>
          {isDirty && !isPrompt && <span className="w-2 h-2 rounded-full bg-accent shrink-0" />}
        </div>
        {original !== undefined ? (
          // A library file always comes back, so offer its original text instead of deleting it.
          isChanged && onResetFile && (
            <Button
              variant="ghost"
              size="icon"
              className="w-6 h-6 shrink-0"
              title={t('sidebar.reset_title')}
              aria-label={`${t('sidebar.reset_title')}: ${fullName}`}
              onClick={(e) => {
                e.stopPropagation();
                setResetTarget(file);
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </Button>
          )
        ) : (
          <Button
            variant="ghost"
            size="icon"
            className={`w-6 h-6 hover:bg-destructive/10 hover:text-destructive ${deletingFileId === file.id ? 'opacity-100' : 'hidden group-hover:inline-flex focus-visible:inline-flex [@media(hover:none)]:inline-flex'} ${isActive ? 'text-primary' : ''}`}
            disabled={deletingFileId === file.id}
            onClick={(e) => {
              e.stopPropagation();
              setDeleteTarget({ id: file.id, filename: file.filename });
            }}
          >
            {deletingFileId === file.id
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
              : <Trash2 className="w-3.5 h-3.5" />}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="h-full bg-sidebar flex flex-col border-r border-border">
      <div className="p-4 border-b border-border flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-wider text-sidebar-foreground/70">
          {aiMode === 'chat' ? t('sidebar.prompts') : t('sidebar.files')}
        </h2>
        {aiMode !== 'chat' && <Dialog open={isDialogOpen} onOpenChange={(open) => { setIsDialogOpen(open); if (!open) { setNewFilename(''); setCreateError(''); } }}>
          <DialogTrigger asChild>
            <Button variant="ghost" size="icon" className="w-6 h-6 hover:bg-sidebar-accent">
              <Plus className="w-4 h-4" />
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('sidebar.create_file_title')}</DialogTitle>
            </DialogHeader>
            <div className="flex gap-2 mt-4">
              <Input
                value={newFilename}
                onChange={e => { setNewFilename(e.target.value); setCreateError(''); }}
                placeholder={t('sidebar.filename_placeholder')}
                onKeyDown={e => e.key === 'Enter' && handleCreate()}
              />
              <Button onClick={handleCreate} disabled={createFile.isPending}>
                {createFile.isPending
                  ? <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" />{t('sidebar.creating')}</>
                  : t('sidebar.create_btn')}
              </Button>
            </div>
            {createError && <p className="text-sm text-destructive mt-1">{createError}</p>}
          </DialogContent>
        </Dialog>}
      </div>
      
      {library && (
        <div className="relative px-2 pt-2 shrink-0">
          <Search className="absolute left-4 top-1/2 mt-1 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => e.key === 'Escape' && setSearch('')}
            placeholder={t('sidebar.search_placeholder')}
            aria-label={t('sidebar.search_placeholder')}
            className="h-8 pl-7 pr-7 text-sm"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              title={t('sidebar.search_clear')}
              aria-label={t('sidebar.search_clear')}
              className="absolute right-3.5 top-1/2 mt-1 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {(() => {
          const isChatMode = aiMode === 'chat';
          const filteredFiles = openFiles.filter(f =>
            isChatMode ? f.filename.endsWith('.prompt') : !f.filename.endsWith('.prompt')
          );

          if (filteredFiles.length === 0 && !creatingFile) {
            return (
              <div className="text-center p-4 text-sm text-muted-foreground flex flex-col items-center">
                {isChatMode ? (
                  <>
                    <MessageCircle className="w-8 h-8 mb-2 opacity-20" />
                    <p>{t('sidebar.no_prompts')}</p>
                    <p className="text-xs mt-1">{t('sidebar.no_prompts_hint')}</p>
                  </>
                ) : (
                  <>
                    <FileIcon className="w-8 h-8 mb-2 opacity-20" />
                    <p>{t('sidebar.no_files')}</p>
                  </>
                )}
              </div>
            );
          }

          const visibleFiles = isSearching ? filteredFiles.filter(f => matchesFileSearch(f.filename, search)) : filteredFiles;

          return <>
            {isSearching && visibleFiles.length === 0 && (
              <p className="p-4 text-center text-sm text-muted-foreground">{t('sidebar.search_none')}</p>
            )}
            {creatingFile && !isChatMode && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span className="truncate text-sm italic">{t('sidebar.creating')}</span>
              </div>
            )}
            {library
              ? teacherFileSections(visibleFiles, library).map(({ section, files }) => (
                  <div key={section} className="space-y-0.5 pb-2">
                    <button
                      type="button"
                      aria-expanded={isSearching || !collapsed[section]}
                      onClick={() => setCollapsed(prev => ({ ...prev, [section]: !prev[section] }))}
                      className="w-full flex items-center gap-1 px-1 py-1 text-xs font-semibold text-sidebar-foreground/70 hover:text-sidebar-foreground"
                    >
                      <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${collapsed[section] && !isSearching ? '-rotate-90' : ''}`} />
                      <span className="truncate">{t(`sidebar.section_${section}${isChatMode ? '_prompts' : ''}`)}</span>
                      <span className="font-normal opacity-70">({files.length})</span>
                    </button>
                    {(isSearching || !collapsed[section]) && files.map(renderFile)}
                  </div>
                ))
              : filteredFiles.map(renderFile)}
          </>;
        })()}
      </div>

      {/* Delete confirmation dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sidebar.delete_title')}</DialogTitle>
            <DialogDescription>
              {t('sidebar.delete_image_confirm', { filename: deleteTarget?.filename ?? '' })} {t('sidebar.delete_cannot_undo')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>{t('common.cancel')}</Button>
            <Button
              variant="destructive"
              disabled={deletingFileId === deleteTarget?.id}
              onClick={() => {
                if (!deleteTarget) return;
                setDeletingFileId(deleteTarget.id);
                setDeleteTarget(null);
                deleteFile.mutate({ id: deleteTarget.id }, {
                  onSuccess: () => {
                    if (activeFileId === deleteTarget.id) setActiveFile(null);
                    // deletingFileId cleared by useEffect when file leaves openFiles
                  },
                  onError: () => setDeletingFileId(null),
                });
              }}
            >
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset confirmation dialog (teacher workspace) */}
      <Dialog open={!!resetTarget} onOpenChange={(open) => { if (!open) setResetTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sidebar.reset_title')}</DialogTitle>
            <DialogDescription>{t('sidebar.reset_desc', { filename: resetTarget?.filename ?? '' })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetTarget(null)}>{t('common.cancel')}</Button>
            <Button
              onClick={() => {
                if (resetTarget) void onResetFile?.(resetTarget);
                setResetTarget(null);
              }}
            >
              {t('sidebar.reset_btn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Images section — hidden in chat mode */}
      {aiMode !== 'chat' && <div className="border-t border-border shrink-0">
        <div className="p-4 flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-sidebar-foreground/70">{t('sidebar.images')}</h2>
          <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={handleUploadImage} />
          <Button variant="ghost" size="icon" className="w-6 h-6 hover:bg-sidebar-accent" onClick={() => imageInputRef.current?.click()} disabled={uploading} title={t('ui.upload_image')}>
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          </Button>
        </div>
        {images.length > 0 && (
          <div className="px-2 pb-2 space-y-1 max-h-40 overflow-y-auto">
            {images.map(img => (
              <div key={img.filename} className="flex items-center justify-between px-3 py-2 rounded-lg text-sidebar-foreground hover:bg-sidebar-accent group">
                <div className="flex items-center gap-2 overflow-hidden">
                  <Image className="w-4 h-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm" title={img.filename}>{imageCodeName(img.filename)}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="w-6 h-6 opacity-0 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => handleDeleteImage(img.filename)}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
        {images.length === 0 && (
          <p className="px-4 pb-2 text-xs text-muted-foreground">{t('sidebar.no_images')}</p>
        )}
        <div className="h-3 shrink-0" />
      </div>}
    </div>
  );
}
