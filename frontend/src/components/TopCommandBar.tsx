"use client";

import React, { useEffect, useRef } from "react";
import { Menu, Search, Plus, Sparkles, FileSpreadsheet, Loader2, X } from "lucide-react";
import type { DashboardView } from "@/components/DashboardSidebar";

const VIEW_TITLES: Record<DashboardView, string> = {
  overview: "Overview",
  studio: "Extractor Studio",
  contacts: "Contacts",
};

interface TopCommandBarProps {
  activeView: DashboardView;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpenMobileNav: () => void;
  onUploadClick: () => void;
  onTrySamples: () => void;
  isLoadingSamples: boolean;
  isExtracting: boolean;
  onQuickExportExcel: () => void;
  canExport: boolean;
  isExporting: boolean;
}

export default function TopCommandBar({
  activeView,
  searchQuery,
  onSearchChange,
  onOpenMobileNav,
  onUploadClick,
  onTrySamples,
  isLoadingSamples,
  isExtracting,
  onQuickExportExcel,
  canExport,
  isExporting,
}: TopCommandBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <header className="sticky top-0 z-20 h-14 vault-panel-strong border-x-0 border-t-0 px-4 sm:px-6 flex items-center justify-between gap-3">
      {/* Left: Mobile toggle + Breadcrumb */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          className="lg:hidden p-1.5 rounded-xl border border-border-warm bg-elevated text-champagne cursor-pointer"
          aria-label="Open navigation"
        >
          <Menu className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden sm:inline text-champagne-muted">Workspace</span>
          <span className="hidden sm:inline text-champagne-muted/50">/</span>
          <h1 className="font-semibold text-champagne tracking-tight truncate">{VIEW_TITLES[activeView]}</h1>
        </div>
      </div>

      {/* Center: Quick search */}
      <div className="relative flex-1 max-w-md hidden md:block">
        <Search className="w-3.5 h-3.5 text-champagne-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search contacts..."
          aria-label="Quick search contacts"
          className="w-full h-8 pl-8 pr-16 text-xs rounded-xl bg-elevated border border-border-warm text-champagne placeholder:text-champagne-muted/75 focus:outline-none focus:border-brass transition-colors"
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-champagne-muted hover:text-champagne cursor-pointer"
            aria-label="Clear quick search"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          <kbd className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md text-[10px] text-champagne-muted bg-app/50 border border-border-subtle pointer-events-none">
            Ctrl K
          </kbd>
        )}
      </div>

      {/* Right: Primary Actions */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onTrySamples}
          disabled={isExtracting || isLoadingSamples}
          className="hidden sm:inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-medium bg-elevated hover:border-brass/50 text-champagne border border-border-warm transition-colors cursor-pointer disabled:opacity-50"
        >
          {isLoadingSamples ? (
            <Loader2 className="w-3.5 h-3.5 text-brass animate-spin" />
          ) : (
            <Sparkles className="w-3.5 h-3.5 text-brass" />
          )}
          <span>{isLoadingSamples ? "Loading" : "Try 2 Sample Cards"}</span>
        </button>

        <button
          type="button"
          onClick={onUploadClick}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold bg-brass hover:bg-brass-hover text-brass-ink transition-colors cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Upload Cards</span>
          <span className="sm:hidden">Upload</span>
        </button>

        <button
          type="button"
          onClick={onQuickExportExcel}
          disabled={!canExport || isExporting}
          title={canExport ? "Export extracted contacts to Excel" : "No extracted records yet"}
          className="hidden xl:inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold bg-success/15 hover:bg-success/25 text-success border border-success/35 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isExporting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileSpreadsheet className="w-3.5 h-3.5" />
          )}
          <span>Export Excel</span>
        </button>
      </div>
    </header>
  );
}
