"use client";

import React from "react";
import {
  Layers,
  Gauge,
  CheckSquare,
  Copy,
  ArrowUpRight,
  Sparkles,
  ScanLine,
  Image as ImageIcon,
} from "lucide-react";
import { CardItem } from "@/types/extractor";

interface OverviewDashboardProps {
  items: CardItem[];
  onInspectContact: () => void;
  onOpenStudio: () => void;
  onTrySamples: () => void;
  isLoadingSamples: boolean;
  isExtracting: boolean;
}

export default function OverviewDashboard({
  items,
  onInspectContact,
  onOpenStudio,
  onTrySamples,
  isLoadingSamples,
  isExtracting,
}: OverviewDashboardProps) {
  const doneItems = items.filter((i) => i.status === "done");
  const totalExtracted = doneItems.length;
  const activeCount = items.filter((i) => i.status === "queued" || i.status === "processing").length;
  const reviewedCount = doneItems.filter((i) => i.isReviewed).length;
  const reviewPct = totalExtracted > 0 ? Math.round((reviewedCount / totalExtracted) * 100) : 0;
  const duplicatesCount = doneItems.filter((i) => Boolean(i.data?.is_duplicate)).length;

  const ocrMeans = doneItems
    .map((i) => i.data?.confidence?.ocr_mean)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const avgOcrNum =
    ocrMeans.length > 0
      ? Math.round((ocrMeans.reduce((a, b) => a + b, 0) / ocrMeans.length) * 100)
      : null;

  // Field completeness metrics
  const fields = [
    { key: "company_name" as const, label: "Company name" },
    { key: "email" as const, label: "Email" },
    { key: "phone" as const, label: "Phone" },
    { key: "website" as const, label: "Website" },
  ].map((f) => {
    const filled = doneItems.filter((i) => Boolean(i.data?.[f.key]?.trim())).length;
    const pct = totalExtracted > 0 ? Math.round((filled / totalExtracted) * 100) : 0;
    return { ...f, filled, pct };
  });

  // OCR confidence distribution buckets
  const bHigh = ocrMeans.filter((s) => s >= 0.9).length;
  const bMid = ocrMeans.filter((s) => s >= 0.75 && s < 0.9).length;
  const bLow = ocrMeans.filter((s) => s < 0.75).length;
  const maxBucket = Math.max(1, bHigh, bMid, bLow);
  const buckets = [
    { label: "90–100%", count: bHigh, color: "var(--color-success)" },
    { label: "75–89%", count: bMid, color: "var(--color-brass)" },
    { label: "<75%", count: bLow, color: "var(--color-warning)" },
  ];

  const recentCards = [...doneItems].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);

  return (
    <div className="space-y-5">
      {/* 4 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl vault-panel vault-lift p-4 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs font-medium text-champagne-muted">
            <span>Total extracted</span>
            <Layers className="w-4 h-4 shrink-0 text-champagne-muted" />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold text-champagne tabular-nums">{totalExtracted}</span>
            <span className="text-xs text-champagne-muted tabular-nums">
              {activeCount > 0 ? `${activeCount} in queue` : "Session total"}
            </span>
          </div>
        </div>

        <div className="rounded-2xl vault-panel vault-lift p-4 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs font-medium text-champagne-muted">
            <span>Avg OCR accuracy</span>
            <Gauge className="w-4 h-4 shrink-0 text-success" />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold text-champagne tabular-nums">
              {avgOcrNum !== null ? `${avgOcrNum}%` : "—"}
            </span>
            <span className="text-xs text-champagne-muted tabular-nums">
              {ocrMeans.length > 0 ? `${ocrMeans.length} scored` : "No scans yet"}
            </span>
          </div>
        </div>

        <div className="rounded-2xl vault-panel vault-lift p-4 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs font-medium text-champagne-muted">
            <span>Review progress</span>
            <CheckSquare className="w-4 h-4 shrink-0 text-brass" />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold text-champagne tabular-nums">{reviewPct}%</span>
            <span className="text-xs text-champagne-muted tabular-nums">
              {reviewedCount} of {totalExtracted}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 rounded-full bg-elevated overflow-hidden">
            <div
              className="h-full bg-brass origin-left transition-transform duration-300"
              style={{ transform: `scaleX(${reviewPct / 100})` }}
            />
          </div>
        </div>

        <div className="rounded-2xl vault-panel vault-lift p-4 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs font-medium text-champagne-muted">
            <span>Duplicates caught</span>
            <Copy className={`w-4 h-4 shrink-0 ${duplicatesCount > 0 ? "text-warning" : "text-champagne-muted"}`} />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className={`text-2xl font-semibold tabular-nums ${duplicatesCount > 0 ? "text-warning" : "text-champagne"}`}>
              {duplicatesCount}
            </span>
            <span className="text-xs text-champagne-muted">Auto-flagged</span>
          </div>
        </div>
      </div>

      {/* Empty prompt when no extractions exist yet */}
      {totalExtracted === 0 && (
        <div className="rounded-2xl vault-panel border-dashed px-6 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-champagne">No cards extracted in this session</h2>
            <p className="text-xs sm:text-sm text-champagne-muted">
              Run 2 fictional sample cards through RapidOCR and Groq, or open Extractor Studio to upload your own.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={onTrySamples}
              disabled={isExtracting || isLoadingSamples}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl text-xs font-semibold bg-brass hover:bg-brass-hover text-brass-ink transition-colors cursor-pointer disabled:opacity-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isLoadingSamples ? "Loading samples" : "Try 2 Sample Cards"}</span>
            </button>
            <button
              type="button"
              onClick={onOpenStudio}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl text-xs font-medium bg-elevated border border-border-warm text-champagne hover:border-brass/50 transition-colors cursor-pointer"
            >
              <ScanLine className="w-3.5 h-3.5 text-brass" />
              <span>Open Studio</span>
            </button>
          </div>
        </div>
      )}

      {/* Bento Analytics Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Field Completeness Breakdown */}
        <div className="lg:col-span-6 rounded-2xl vault-panel p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-champagne">Field completeness</h2>
            <span className="text-xs text-champagne-muted tabular-nums">
              {totalExtracted} records
            </span>
          </div>

          <div className="space-y-3.5">
            {fields.map((f) => (
              <div key={f.key} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-champagne font-medium">{f.label}</span>
                  <span className="text-champagne-muted tabular-nums">
                    {f.filled}/{totalExtracted} ({f.pct}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-elevated overflow-hidden">
                  <div
                    className="h-full rounded-full bg-brass origin-left transition-transform duration-300"
                    style={{ transform: `scaleX(${f.pct / 100})` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* OCR Confidence Distribution (Pure Lightweight SVG) */}
        <div className="lg:col-span-6 rounded-2xl vault-panel p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-champagne">OCR confidence distribution</h2>
            <span className="text-xs text-champagne-muted tabular-nums">
              {ocrMeans.length} scored
            </span>
          </div>

          <svg
            viewBox="0 0 360 156"
            className="w-full h-40 overflow-visible"
            role="img"
            aria-label="OCR confidence distribution bar chart"
          >
            {/* Baseline & subtle grid */}
            <line x1="20" y1="124" x2="340" y2="124" stroke="var(--color-border-warm)" strokeWidth="1" />
            <line x1="20" y1="74" x2="340" y2="74" stroke="var(--color-border-subtle)" strokeWidth="1" strokeDasharray="3 4" />
            <line x1="20" y1="24" x2="340" y2="24" stroke="var(--color-border-subtle)" strokeWidth="1" strokeDasharray="3 4" />

            {buckets.map((b, idx) => {
              const barW = 68;
              const gap = 36;
              const x = 42 + idx * (barW + gap);
              const maxH = 96;
              const h = b.count > 0 ? Math.max(8, Math.round((b.count / maxBucket) * maxH)) : 3;
              const y = 124 - h;
              return (
                <g key={b.label}>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx="6"
                    fill={b.count > 0 ? b.color : "var(--color-elevated)"}
                  />
                  <text
                    x={x + barW / 2}
                    y={y - 7}
                    textAnchor="middle"
                    fill="var(--color-champagne)"
                    fontSize="12"
                    fontWeight="600"
                  >
                    {b.count}
                  </text>
                  <text
                    x={x + barW / 2}
                    y="144"
                    textAnchor="middle"
                    fill="var(--color-champagne-muted)"
                    fontSize="11"
                  >
                    {b.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Recent Extractions Feed */}
      <div className="rounded-2xl vault-panel overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-subtle flex items-center justify-between">
          <h2 className="text-sm font-semibold text-champagne">Recent extractions</h2>
          {totalExtracted > 0 && (
            <button
              type="button"
              onClick={onInspectContact}
              className="inline-flex items-center gap-1 text-xs font-medium text-brass hover:text-brass-hover cursor-pointer"
            >
              <span>View all contacts</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {recentCards.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-champagne-muted">
            Extracted cards will appear here with OCR accuracy and review status.
          </div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {recentCards.map((item) => {
              const ocrMean = item.data?.confidence?.ocr_mean;
              const pct = typeof ocrMean === "number" ? Math.round(ocrMean * 100) : null;
              return (
                <li
                  key={item.id}
                  className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-elevated/40 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-8 rounded-md overflow-hidden border border-border-warm bg-elevated shrink-0 flex items-center justify-center">
                      {item.previewUrl ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={item.previewUrl}
                          alt={item.fileName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5 text-champagne-muted" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-champagne truncate">
                        {item.data?.company_name || item.fileName}
                      </div>
                      <div className="text-xs text-champagne-muted truncate">
                        {item.data?.email || item.data?.phone || "No contact extracted"}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {pct !== null && (
                      <span
                        className={`px-2 py-0.5 rounded-md text-xs border tabular-nums ${
                          pct >= 85
                            ? "bg-success/10 text-success border-success/30"
                            : "bg-warning/10 text-warning border-warning/35"
                        }`}
                      >
                        OCR {pct}%
                      </span>
                    )}
                    {item.data?.is_duplicate && (
                      <span className="px-2 py-0.5 rounded-md text-xs bg-warning/15 text-warning border border-warning/40">
                        Duplicate
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={onInspectContact}
                      className="h-7 px-2.5 rounded-lg text-xs font-medium bg-elevated border border-border-warm text-champagne hover:border-brass/50 transition-colors cursor-pointer"
                    >
                      Inspect
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
