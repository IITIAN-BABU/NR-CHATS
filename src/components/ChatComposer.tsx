import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Image as ImageIcon, Lock, Send, X } from 'lucide-react';
import {
  IMAGE_DISABLED_MESSAGE,
  IMAGE_DISABLED_TOOLTIP,
  fetchLatestImagesEnabled,
} from '../lib/appControls';
import {
  compressImage,
  type CompressedImageResult,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_DIMENSION,
  formatBytes,
} from '../lib/imageCompression';

export interface ChatComposerHandle {
  focus: (options?: FocusOptions) => void;
  isFocused: () => boolean;
  restoreDraft: (text: string) => void;
  clearPendingImage: () => void;
}

interface ChatComposerProps {
  imagesEnabled: boolean;
  sendingCount: number;
  onSendMessage: (text: string, imagePayload: CompressedImageResult | null) => boolean;
  onNotice: (message: string) => void;
  onInputFocus?: () => void;
}

const ChatComposerInner = forwardRef<ChatComposerHandle, ChatComposerProps>(
  ({ imagesEnabled, sendingCount, onSendMessage, onNotice, onInputFocus }, ref) => {
    const [draftText, setDraftText] = useState('');
    const [pendingImage, setPendingImage] = useState<CompressedImageResult | null>(null);
    const [imageCompressing, setImageCompressing] = useState(false);

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const imagesEnabledRef = useRef(imagesEnabled);

    useEffect(() => {
      imagesEnabledRef.current = imagesEnabled;
    }, [imagesEnabled]);

    const clearSelectedImage = useCallback(() => {
      setPendingImage(null);
      setImageCompressing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focus: (options?: FocusOptions) => {
          textareaRef.current?.focus(options);
        },
        isFocused: () => document.activeElement === textareaRef.current,
        restoreDraft: (text: string) => {
          setDraftText((curr) => (curr ? curr : text));
        },
        clearPendingImage: clearSelectedImage,
      }),
      [clearSelectedImage]
    );

    // Immediately clear any selected/compressing photo if Admin disables image sending
    useEffect(() => {
      if (!imagesEnabled) {
        clearSelectedImage();
      }
    }, [imagesEnabled, clearSelectedImage]);

    const handleOpenFilePicker = useCallback(() => {
      if (!imagesEnabledRef.current) {
        clearSelectedImage();
        onNotice(IMAGE_DISABLED_MESSAGE);
        return;
      }
      if (imageCompressing) return;
      fileInputRef.current?.click();
    }, [clearSelectedImage, imageCompressing, onNotice]);

    const handlePickImage = useCallback(
      async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!imagesEnabledRef.current) {
          clearSelectedImage();
          onNotice(IMAGE_DISABLED_MESSAGE);
          return;
        }
        if (!file) return;
        if (!file.type || !file.type.startsWith('image/')) {
          onNotice('Please select a valid image file.');
          return;
        }

        const latestAllowedBefore = await fetchLatestImagesEnabled(imagesEnabledRef.current);
        if (!latestAllowedBefore || !imagesEnabledRef.current) {
          clearSelectedImage();
          onNotice(IMAGE_DISABLED_MESSAGE);
          return;
        }

        setImageCompressing(true);
        setPendingImage(null);
        try {
          const compressed = await compressImage(file, DEFAULT_MAX_DIMENSION, DEFAULT_MAX_BYTES);
          const latestAllowedAfter = await fetchLatestImagesEnabled(imagesEnabledRef.current);
          if (!latestAllowedAfter || !imagesEnabledRef.current) {
            clearSelectedImage();
            onNotice(IMAGE_DISABLED_MESSAGE);
            return;
          }
          setPendingImage(compressed);
          if (compressed.exceedsCap) {
            onNotice(
              `Image is still too large (${formatBytes(compressed.compressedBytes)}). Max allowed is 250 KB.`
            );
          }
        } catch (err) {
          console.error('[NR CHATS] Image compression failed:', err);
          onNotice('Could not process this image. Please try another photo.');
        } finally {
          setImageCompressing(false);
        }
      },
      [clearSelectedImage, onNotice]
    );

    const submitCurrentDraft = useCallback(() => {
      if (imageCompressing) {
        onNotice('Please wait for image compression to finish.');
        return;
      }
      if (pendingImage && !imagesEnabledRef.current) {
        clearSelectedImage();
        onNotice(IMAGE_DISABLED_MESSAGE);
        return;
      }
      if (pendingImage?.exceedsCap) {
        onNotice('Image exceeds the 250 KB safe limit. Please pick a smaller photo.');
        return;
      }

      const trimmed = draftText.trim();
      if (!trimmed && !pendingImage) {
        textareaRef.current?.focus({ preventScroll: true });
        return;
      }
      if (trimmed.length > 2000) {
        onNotice('Message is too long (maximum 2,000 characters).');
        textareaRef.current?.focus({ preventScroll: true });
        return;
      }

      const accepted = onSendMessage(trimmed, pendingImage);
      if (accepted) {
        setDraftText('');
        if (pendingImage) {
          setPendingImage(null);
        }
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
          textareaRef.current.focus({ preventScroll: true });
        }
        window.requestAnimationFrame(() => {
          textareaRef.current?.focus({ preventScroll: true });
        });
      }
    }, [clearSelectedImage, draftText, imageCompressing, onNotice, onSendMessage, pendingImage]);

    const handleFormSubmit = useCallback(
      (e: React.FormEvent) => {
        e.preventDefault();
        submitCurrentDraft();
      },
      [submitCurrentDraft]
    );

    const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setDraftText(e.target.value);
      const el = e.currentTarget;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    }, []);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          submitCurrentDraft();
        }
      },
      [submitCurrentDraft]
    );

    const canSend =
      !imageCompressing &&
      (draftText.trim().length > 0 || Boolean(pendingImage && !pendingImage.exceedsCap));

    return (
      <form
        onSubmit={handleFormSubmit}
        className="sticky bottom-0 z-10 shrink-0 w-full px-2.5 sm:px-4 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] bg-[#f0f2f5] dark:bg-slate-900 border-t border-slate-200/80 dark:border-slate-800 space-y-2"
      >
        {(imageCompressing || pendingImage) && (
          <div className="flex items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 shadow-2xs">
            {imageCompressing ? (
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 py-1">
                <span className="h-4 w-4 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                <span>Compressing...</span>
              </div>
            ) : pendingImage ? (
              <>
                <img
                  src={pendingImage.dataUrl}
                  alt="Selected image preview"
                  className="h-14 w-14 shrink-0 rounded-lg object-cover border border-slate-200 dark:border-slate-700"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    Photo ready to send
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatBytes(pendingImage.originalBytes)} →{' '}
                    {formatBytes(pendingImage.compressedBytes)}
                  </p>
                  {pendingImage.exceedsCap && (
                    <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                      Exceeds 250 KB safe limit — choose a smaller image.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPendingImage(null)}
                  aria-label="Remove selected image"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-300 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </>
            ) : null}
          </div>
        )}

        <div className="flex items-end gap-2 w-full overflow-visible">
          <span
            className={`relative inline-flex shrink-0 ${!imagesEnabled ? 'cursor-not-allowed' : ''}`}
            title={imagesEnabled ? 'Send photo' : IMAGE_DISABLED_TOOLTIP}
            aria-label={imagesEnabled ? 'Attach photo' : IMAGE_DISABLED_TOOLTIP}
            onClick={!imagesEnabled ? handleOpenFilePicker : undefined}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              disabled={!imagesEnabled || imageCompressing}
              onChange={handlePickImage}
              className="hidden"
              aria-hidden="true"
            />
            <button
              type="button"
              disabled={!imagesEnabled || imageCompressing}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleOpenFilePicker}
              aria-label={imagesEnabled ? 'Attach photo' : IMAGE_DISABLED_TOOLTIP}
              title={imagesEnabled ? 'Send photo' : IMAGE_DISABLED_TOOLTIP}
              className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors shadow-2xs ${
                imagesEnabled
                  ? 'hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-400 disabled:opacity-45'
                  : 'opacity-50 pointer-events-none'
              }`}
            >
              <ImageIcon className="h-4 w-4 shrink-0" />
            </button>
            {!imagesEnabled && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-700 dark:bg-slate-200 text-white dark:text-slate-900 ring-2 ring-[#f0f2f5] dark:ring-slate-900"
              >
                <Lock className="h-2.5 w-2.5" />
              </span>
            )}
          </span>
          <textarea
            key="nr-chat-composer-textarea"
            ref={textareaRef}
            rows={1}
            maxLength={2000}
            enterKeyHint="send"
            value={draftText}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={onInputFocus}
            placeholder={pendingImage ? 'Add a caption...' : 'Type a message'}
            className="flex-1 min-w-0 max-h-[120px] resize-none overflow-y-auto rounded-3xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2.5 text-base leading-snug text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 shadow-2xs"
          />
          <button
            type="submit"
            onMouseDown={(e) => e.preventDefault()}
            disabled={!canSend}
            aria-label="Send message"
            data-sending={sendingCount > 0 ? 'true' : undefined}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white hover:bg-emerald-700 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed transition-all shadow-xs"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    );
  }
);

ChatComposerInner.displayName = 'ChatComposer';

export const ChatComposer = React.memo(ChatComposerInner);
