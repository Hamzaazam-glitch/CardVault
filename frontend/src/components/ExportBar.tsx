"use client";

import React, { useState } from "react";
import { AlertTriangle, FileSpreadsheet, FileText, Loader2, X } from "lucide-react";
import { CardItem } from "@/types/extractor";
import { exportToCSV, exportToExcel } from "@/utils/exportUtils";
import { getRecords } from "@/services/extractorService";
import { useToast } from "@/components/Toast";

interface ExportBarProps {
  items: CardItem[];
}

export default function ExportBar({ items }: ExportBarProps) {
  const [onlyReviewed, setOnlyReviewed] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportingType, setExportingType] = useState<"csv" | "excel" | null>(null);
  const [pendingExportType, setPendingExportType] = useState<"csv" | "excel" | null>(null);
  const [showUnsavedModal, setShowUnsavedModal] = useState(false);
  const { showToast } = useToast();

  const doneItems = items.filter((i) => i.status === "done");
  const reviewedCount = doneItems.filter((i) => i.isReviewed).length;
  const eligibleLocalCount = onlyReviewed ? reviewedCount : doneItems.length;

  const unsavedCount = items.filter(
    (i) => i.saveStatus === "failed" || i.saveStatus === "saving"
  ).length;

  const runFreshExport = async (type: "csv" | "excel") => {
    setIsExporting(true);
    setExportingType(type);
    try {
      const freshRecords = await getRecords(onlyReviewed ? { reviewed: true } : undefined);
      const eligible = onlyReviewed
        ? freshRecords.filter((r) => Boolean(r.reviewed))
        : freshRecords;

      if (!eligible || eligible.length === 0) {
        showToast({
          type: "info",
          title: "No Records to Export",
          description: onlyReviewed
            ? "No reviewed records found on the backend."
            : "No records found on the backend.",
        });
        return;
      }

      if (type === "csv") {
        const res = exportToCSV(eligible, { onlyReviewed });
        showToast({
          type: "success",
          title: "CSV Exported",
          description: `Downloaded ${res.count} records (${res.filename}).`,
        });
      } else {
        const res = await exportToExcel(eligible, { onlyReviewed });
        showToast({
          type: "success",
          title: "Excel Exported",
          description: `Downloaded ${res.count} records (${res.filename}).`,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to fetch saved records";
      showToast({
        type: "error",
        title: "Export Failed",
        description: `${msg}. No file was exported.`,
      });
    } finally {
      setIsExporting(false);
      setExportingType(null);
    }
  };

  const handleExportClick = (type: "csv" | "excel") => {
    if (unsavedCount > 0) {
      setPendingExportType(type);
      setShowUnsavedModal(true);
      return;
    }
    void runFreshExport(type);
  };

  return (
    <>
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl vault-panel">
        <div className="flex items-center gap-3 flex-wrap">
          <label
            htmlFor="reviewed-toggle"
            className="flex items-center gap-2.5 cursor-pointer text-xs sm:text-sm font-medium text-champagne select-none"
          >
            <div className="relative">
              <input
                id="reviewed-toggle"
                type="checkbox"
                checked={onlyReviewed}
                onChange={(e) => setOnlyReviewed(e.target.checked)}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-elevated rounded-full peer peer-checked:bg-brass border border-border-warm transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4" />
            </div>
            <span>Reviewed only</span>
          </label>
          <span className="text-xs px-2 py-0.5 rounded-md bg-elevated text-champagne-muted border border-border-subtle tabular-nums">
            {eligibleLocalCount} ready
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleExportClick("csv")}
            disabled={isExporting}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs sm:text-sm font-medium bg-elevated hover:border-brass/60 text-champagne border border-border-warm transition-colors cursor-pointer disabled:opacity-50"
          >
            {isExporting && exportingType === "csv" ? (
              <Loader2 className="w-4 h-4 animate-spin text-brass" />
            ) : (
              <FileText className="w-4 h-4 text-brass" />
            )}
            <span>{isExporting && exportingType === "csv" ? "Exporting..." : "Export CSV"}</span>
          </button>

          <button
            type="button"
            onClick={() => handleExportClick("excel")}
            disabled={isExporting}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-xl text-xs sm:text-sm font-semibold bg-success/15 hover:bg-success/25 text-success border border-success/35 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isExporting && exportingType === "excel" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            <span>{isExporting && exportingType === "excel" ? "Exporting..." : "Export Excel"}</span>
          </button>
        </div>
      </div>

      {showUnsavedModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full vault-modal rounded-2xl p-5 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2 text-warning font-semibold text-sm">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Unsaved changes</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowUnsavedModal(false);
                  setPendingExportType(null);
                }}
                className="p-1 rounded-md text-champagne-muted hover:text-champagne hover:bg-elevated cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs sm:text-sm text-champagne-muted leading-relaxed">
              {unsavedCount} {unsavedCount === 1 ? "row has" : "rows have"} unsaved changes. Exports fetch fresh records directly from the server.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowUnsavedModal(false);
                  setPendingExportType(null);
                }}
                className="h-9 px-3.5 rounded-lg text-xs font-medium text-champagne bg-elevated border border-border-warm cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const type = pendingExportType;
                  setShowUnsavedModal(false);
                  setPendingExportType(null);
                  if (type) void runFreshExport(type);
                }}
                className="h-9 px-3.5 rounded-lg text-xs font-semibold bg-warning text-white cursor-pointer"
              >
                Export anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
