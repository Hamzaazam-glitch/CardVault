"use client";

import React from "react";
import { Loader2, CheckCircle2, AlertOctagon, RotateCw, Clock } from "lucide-react";
import { CardItem } from "@/types/extractor";

interface ProcessingTrackerProps {
  items: CardItem[];
  onRetryFailed: (id?: string) => void;
  isRetrying?: boolean;
}

export default function ProcessingTracker({ items, onRetryFailed, isRetrying }: ProcessingTrackerProps) {
  const queued = items.filter((i) => i.status === "queued").length;
  const processing = items.filter((i) => i.status === "processing").length;
  const done = items.filter((i) => i.status === "done").length;
  const failed = items.filter((i) => i.status === "failed");

  if (items.length === 0) return null;

  const ratio = done / items.length;
  const percentDone = Math.round(ratio * 100);

  return (
    <div className="rounded-2xl vault-panel px-4 py-3.5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-2 flex-1 min-w-0">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-champagne inline-flex items-center gap-2">
              {processing > 0 ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-brass animate-spin" />
                  <span>Extracting card data</span>
                </>
              ) : failed.length > 0 ? (
                <>
                  <AlertOctagon className="w-3.5 h-3.5 text-error" />
                  <span>{failed.length} failed</span>
                </>
              ) : queued > 0 ? (
                <>
                  <Clock className="w-3.5 h-3.5 text-champagne-muted" />
                  <span>Ready to extract</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                  <span>All items processed</span>
                </>
              )}
            </span>
            <span className="text-champagne-muted tabular-nums">{percentDone}%</span>
          </div>

          <div className="w-full h-1.5 rounded-full bg-elevated overflow-hidden">
            <div
              className="h-full bg-brass origin-left transition-transform duration-300"
              style={{ transform: `scaleX(${ratio})` }}
            />
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs flex-wrap shrink-0">
          {queued > 0 && (
            <span className="px-2 py-0.5 rounded-md bg-elevated text-champagne-muted border border-border-warm tabular-nums">
              {queued} queued
            </span>
          )}
          {processing > 0 && (
            <span className="px-2 py-0.5 rounded-md bg-brass/15 text-brass border border-brass/30 tabular-nums font-medium">
              {processing} running
            </span>
          )}
          {done > 0 && (
            <span className="px-2 py-0.5 rounded-md bg-success/10 text-success border border-success/30 tabular-nums font-medium">
              {done} done
            </span>
          )}
          {failed.length > 0 && (
            <button
              type="button"
              onClick={() => onRetryFailed()}
              disabled={isRetrying}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-error/10 hover:bg-error/20 text-error border border-error/30 font-medium cursor-pointer disabled:opacity-50"
            >
              <RotateCw className={`w-3 h-3 ${isRetrying ? "animate-spin" : ""}`} />
              <span>{isRetrying ? "Retrying" : `Retry ${failed.length} failed`}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
