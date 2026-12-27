"use client";

import React, { useState, useRef, useCallback } from "react";
import { UploadCloud, Image as ImageIcon, X, AlertCircle, Play, Sparkles, Loader2 } from "lucide-react";
import { CardItem, SourceType } from "@/types/extractor";

interface UploadZoneProps {
  items: CardItem[];
  onAddFiles: (files: File[]) => void;
  onTrySamples: () => void;
  isLoadingSamples?: boolean;
  onRemoveItem: (id: string) => void;
  onExtractAll: () => void;
  onUpdateSourceType?: (id: string, sourceType: SourceType) => void;
  isExtracting: boolean;
}

const MAX_FILE_SIZE_MB = 10;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/jpg"];

export default function UploadZone({
  items,
  onAddFiles,
  onTrySamples,
  isLoadingSamples,
  onRemoveItem,
  onExtractAll,
  onUpdateSourceType,
  isExtracting,
}: UploadZoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pendingCount = items.filter((i) => i.status === "queued").length;

  const validateAndAddFiles = useCallback(
    (files: FileList | File[]) => {
      setUploadError(null);
      const validFiles: File[] = [];
      const errors: string[] = [];

      Array.from(files).forEach((file) => {
        if (!ALLOWED_TYPES.includes(file.type.toLowerCase()) && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
          errors.push(`"${file.name}" is unsupported. Upload JPG, PNG, or WebP.`);
          return;
        }
        if (file.size > MAX_FILE_SIZE_BYTES) {
          errors.push(`"${file.name}" exceeds ${MAX_FILE_SIZE_MB}MB.`);
          return;
        }
        validFiles.push(file);
      });

      if (errors.length > 0) {
        setUploadError(errors[0] + (errors.length > 1 ? ` (+${errors.length - 1} more)` : ""));
      }
      if (validFiles.length > 0) {
        onAddFiles(validFiles);
      }
    },
    [onAddFiles]
  );

  return (
    <div className="space-y-4">
      {/* Outer dropzone handles drag-and-drop only (no nested role="button") */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
          if (e.dataTransfer.files?.length) {
            validateAndAddFiles(e.dataTransfer.files);
          }
        }}
        className={`group relative overflow-hidden rounded-2xl vault-panel border-dashed px-6 py-9 transition-colors flex flex-col items-center justify-center text-center ${
          isDragging
            ? "border-brass bg-brass/10"
            : "hover:border-brass/50"
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none w-56 h-56 rounded-full border border-border-subtle absolute -top-24 -right-24 opacity-60"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none w-44 h-44 rounded-full border border-border-subtle absolute -bottom-24 -left-24 opacity-50"
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
          onChange={(e) => {
            if (e.target.files?.length) {
              validateAndAddFiles(e.target.files);
              e.target.value = "";
            }
          }}
          className="hidden"
          id="card-file-input"
        />

        <div
          className={`w-12 h-12 rounded-2xl flex items-center justify-center mb-3.5 transition-colors border ${
            isDragging
              ? "bg-brass text-brass-ink border-brass"
              : "bg-elevated text-brass border-border-warm group-hover:bg-brass group-hover:text-brass-ink group-hover:border-brass"
          }`}
        >
          <UploadCloud className="w-5 h-5" />
        </div>

        <h2 className="text-base font-semibold text-champagne">
          {isDragging ? "Drop images to queue" : "Drop cards, flyers, or banners"}
        </h2>
        <p className="text-xs sm:text-sm text-champagne-muted mt-1 max-w-md">
          JPG, PNG, or WebP up to 10 MB per image. Each visitor session is isolated.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl text-xs font-semibold bg-brass hover:bg-brass-hover text-brass-ink transition-colors cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]"
          >
            Choose files
          </button>
          <button
            type="button"
            onClick={onTrySamples}
            disabled={isExtracting || isLoadingSamples}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl text-xs font-medium bg-elevated hover:border-brass/50 text-champagne border border-border-warm transition-colors cursor-pointer disabled:opacity-50"
          >
            {isLoadingSamples ? (
              <Loader2 className="w-3.5 h-3.5 text-brass animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-brass" />
            )}
            <span>{isLoadingSamples ? "Loading samples" : "Try 2 Sample Cards"}</span>
          </button>
        </div>
      </div>

      {uploadError && (
        <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-error/10 border border-error/30 text-error text-xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{uploadError}</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setUploadError(null);
            }}
            className="p-1 hover:bg-error/10 rounded cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-2 text-xs font-medium text-champagne-muted">
              <span>Queue</span>
              <span className="px-2 py-0.5 rounded-md bg-elevated text-champagne border border-border-subtle tabular-nums">
                {items.length}
              </span>
            </div>

            <button
              type="button"
              onClick={onExtractAll}
              disabled={isExtracting || pendingCount === 0}
              className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl text-xs font-semibold transition-colors ${
                pendingCount === 0
                  ? "bg-elevated text-champagne-muted border border-border-warm cursor-not-allowed"
                  : isExtracting
                  ? "bg-brass/80 text-brass-ink cursor-wait"
                  : "bg-brass hover:bg-brass-hover text-brass-ink cursor-pointer"
              }`}
            >
              <Play className="w-3 h-3 fill-current" />
              <span>
                {isExtracting
                  ? "Extracting"
                  : pendingCount > 0
                  ? `Extract All (${pendingCount})`
                  : "All extracted"}
              </span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
            {items.map((item) => (
              <div
                key={item.id}
                className="group relative rounded-xl vault-panel overflow-hidden hover:border-brass/50 transition-colors flex flex-col min-w-0"
              >
                <div className="relative aspect-[16/10] bg-elevated overflow-hidden flex items-center justify-center">
                  {item.previewUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-champagne-muted/60" />
                  )}

                  <span
                    className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                      item.status === "done"
                        ? "bg-success text-white border-success"
                        : item.status === "failed"
                        ? "bg-error text-white border-error"
                        : item.status === "processing"
                        ? "bg-brass text-white border-brass"
                        : "bg-surface/95 text-champagne border-border-warm"
                    }`}
                  >
                    {item.status === "queued"
                      ? "Queued"
                      : item.status === "processing"
                      ? "Running"
                      : item.status === "done"
                      ? "Done"
                      : "Failed"}
                  </span>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item.id);
                    }}
                    className="absolute top-1.5 right-1.5 p-1 rounded-md bg-surface/90 hover:bg-error text-champagne hover:text-white border border-border-warm transition-colors opacity-80 group-hover:opacity-100 cursor-pointer"
                    aria-label={`Remove ${item.fileName}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>

                <div className="p-2 text-xs min-w-0">
                  <p className="font-medium text-champagne truncate" title={item.fileName}>
                    {item.fileName}
                  </p>
                  <p className="text-[11px] text-champagne-muted tabular-nums">
                    {item.fileSize > 0 ? `${(item.fileSize / 1024).toFixed(0)} KB` : "Saved"}
                  </p>
                  {(item.status === "queued" || item.status === "failed") && (
                    <select
                      value={item.sourceType || "card"}
                      onChange={(e) => onUpdateSourceType?.(item.id, e.target.value as SourceType)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Source type for ${item.fileName}`}
                      className="mt-1.5 w-full bg-elevated border border-border-warm rounded-md px-1.5 py-1 text-[11px] text-champagne cursor-pointer"
                    >
                      <option value="card">Card</option>
                      <option value="paper">Paper Flyer</option>
                      <option value="panaflex">Panaflex</option>
                    </select>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
