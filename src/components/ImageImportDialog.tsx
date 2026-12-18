import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { ScenePreset } from '../types/foveator';
import {
  attachDialogLightDismissFallback,
  closeDialogSmoothly,
} from '../utils/polyfills';
import { CloseIcon, UploadIcon } from './Icons';

interface ImageImportDialogProps {
  open: boolean;
  scenes: ScenePreset[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSelectFile: (file: File) => Promise<void>;
  onSubmitUrl: (url: string) => Promise<void>;
  onSelectScene: (scene: ScenePreset) => Promise<void>;
}

export function ImageImportDialog({
  open,
  scenes,
  busy,
  error,
  onClose,
  onSelectFile,
  onSubmitUrl,
  onSelectScene,
}: ImageImportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const [urlValue, setUrlValue] = useState('');
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => urlInputRef.current?.focus());
    } else if (!open && dialog.open) {
      void closeDialogSmoothly(dialog);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const onNativeClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    const onCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogSmoothly(dialog);
    };

    dialog.addEventListener('close', onNativeClose);
    dialog.addEventListener('cancel', onCancel);
    const detachFallback = attachDialogLightDismissFallback(dialog, () => {
      void closeDialogSmoothly(dialog);
    });

    return () => {
      dialog.removeEventListener('close', onNativeClose);
      dialog.removeEventListener('cancel', onCancel);
      detachFallback();
    };
  }, [onClose]);

  const handleUrlSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlValue.trim() || busy) return;
    await onSubmitUrl(urlValue.trim());
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;

    const file = e.dataTransfer.files?.[0];
    if (file) {
      await onSelectFile(file);
      return;
    }

    const droppedUrl = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (droppedUrl && /^https?:\/\//i.test(droppedUrl.trim())) {
      setUrlValue(droppedUrl.trim());
      await onSubmitUrl(droppedUrl.trim());
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="opt-dialog"
      aria-labelledby="import-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-head">
        <h1 id="import-dialog-title">Load Visual Scene</h1>
        <button
          type="button"
          className="dock-btn"
          style={{ padding: '0 8px', minInlineSize: 32, minBlockSize: 32 }}
          aria-label="Close dialog"
          onClick={() => void closeDialogSmoothly(dialogRef.current)}
        >
          <CloseIcon size={15} />
        </button>
      </div>

      <div className="dialog-body">
        <div
          className={`dropzone ${dragging ? 'dropzone--active' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => void handleDrop(e)}
        >
          <UploadIcon size={22} />
          <div className="dropzone__title">
            {busy ? 'Building linear-light retinal pyramid…' : 'Drop an image here or browse files'}
          </div>
          <div className="dropzone__sub">
            Supports PNG, JPG, WebP, AVIF · You can also paste from clipboard anywhere (⌘V)
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void onSelectFile(file);
                e.target.value = '';
              }
            }}
          />
        </div>

        <form className="url-form" onSubmit={(e) => void handleUrlSubmit(e)}>
          <label htmlFor="scene-url-input" className="sr-only">
            Direct image URL
          </label>
          <input
            ref={urlInputRef}
            id="scene-url-input"
            type="url"
            className="url-input"
            placeholder="Paste a direct image link (https://…)"
            value={urlValue}
            onChange={(e) => setUrlValue(e.target.value)}
            autoFocus
            disabled={busy}
          />
          <button
            type="submit"
            className="dock-btn dock-btn--accent"
            style={{ padding: '0 16px', minBlockSize: 40 }}
            disabled={busy || !urlValue.trim()}
          >
            {busy ? 'Loading…' : 'Load URL'}
          </button>
        </form>

        {error && (
          <p className="dialog-error" role="alert">
            <span aria-hidden="true">!</span>
            <span>{error}</span>
          </p>
        )}

        <div>
          <p className="lab-section__label" style={{ marginBottom: 10 }}>
            Curated Optical Reference Scenes
          </p>
          <div className="scene-gallery">
            {scenes.map((scene) => (
              <button
                key={scene.id}
                type="button"
                className="scene-card"
                disabled={busy}
                onClick={() => void onSelectScene(scene)}
              >
                <img
                  src={scene.url}
                  alt={scene.name}
                  className="scene-card__thumb"
                  loading="lazy"
                />
                <div className="scene-card__meta">
                  <span className="scene-card__title">{scene.name}</span>
                  <span className="scene-card__tag mono">{scene.tag}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  );
}
