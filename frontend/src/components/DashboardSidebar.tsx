"use client";

import React from "react";
import {
  LayoutDashboard,
  ScanLine,
  Users,
  Sun,
  Moon,
  Trash2,
  ShieldCheck,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Lock,
} from "lucide-react";
import type { RateLimitState } from "@/services/extractorService";

export type DashboardView = "overview" | "studio" | "contacts";

interface DashboardSidebarProps {
  activeView: DashboardView;
  onSelectView: (view: DashboardView) => void;
  totalContacts: number;
  isHealthy: boolean | null;
  engineLabel: string;
  sessionShort: string;
  rateLimit: RateLimitState | null;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onResetSession: () => void;
  isResetting?: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: DashboardView; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "studio", label: "Extractor Studio", icon: ScanLine },
  { id: "contacts", label: "Contacts", icon: Users },
];

export default function DashboardSidebar({
  activeView,
  onSelectView,
  totalContacts,
  isHealthy,
  engineLabel,
  sessionShort,
  rateLimit,
  theme,
  onToggleTheme,
  onResetSession,
  isResetting,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
}: DashboardSidebarProps) {
  const content = (isMobileDrawer: boolean) => {
    const compact = !isMobileDrawer && collapsed;
    return (
      <div className="h-full flex flex-col justify-between vault-panel-strong rounded-none lg:rounded-r-2xl border-l-0 border-y-0">
        {/* Brand + Navigation */}
        <div className="flex flex-col min-h-0">
          <div className={`h-14 flex items-center border-b border-border-subtle px-3.5 ${compact ? "justify-center" : "justify-between"}`}>
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-brass text-brass-ink flex items-center justify-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
                <ScanLine className="w-4 h-4" />
              </div>
              {!compact && (
                <div className="min-w-0">
                  <div className="text-sm font-semibold tracking-tight text-champagne leading-none truncate">
                    CardVault
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-champagne-muted truncate">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isHealthy === true
                          ? "bg-success"
                          : isHealthy === false
                          ? "bg-error"
                          : "bg-champagne-muted"
                      }`}
                    />
                    <span className="truncate">{engineLabel}</span>
                  </div>
                </div>
              )}
            </div>

            {isMobileDrawer ? (
              <button
                type="button"
                onClick={onCloseMobile}
                className="p-1.5 rounded-lg text-champagne-muted hover:text-champagne hover:bg-elevated cursor-pointer"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              !compact && (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  className="hidden lg:inline-flex p-1.5 rounded-lg text-champagne-muted hover:text-champagne hover:bg-elevated cursor-pointer"
                  title="Collapse sidebar"
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              )
            )}
          </div>

          {!isMobileDrawer && compact && (
            <div className="flex justify-center pt-2.5">
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-1.5 rounded-lg text-champagne-muted hover:text-champagne hover:bg-elevated cursor-pointer"
                title="Expand sidebar"
                aria-label="Expand sidebar"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            </div>
          )}

          <nav aria-label="Primary navigation" className="p-3 space-y-1.5">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeView === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    onSelectView(id);
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  title={compact ? label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`w-full h-9 rounded-xl px-3 flex items-center gap-2.5 text-sm font-medium transition-colors cursor-pointer ${
                    compact ? "justify-center px-0" : "justify-between"
                  } ${
                    active
                      ? "bg-elevated text-champagne border border-border-warm shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "text-champagne-muted hover:text-champagne hover:bg-elevated/60 border border-transparent"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${active ? "text-brass" : ""}`} />
                    {!compact && <span className="truncate">{label}</span>}
                  </span>
                  {!compact && id === "contacts" && totalContacts > 0 && (
                    <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-brass/15 text-brass border border-brass/30 tabular-nums">
                      {totalContacts}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Session Shield + Theme + Reset */}
        <div className="p-3 border-t border-border-subtle space-y-2.5">
          {!compact && (
            <div className="p-3 rounded-xl vault-subtle space-y-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-success shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-champagne leading-tight">
                    Session isolated
                  </div>
                  <div className="text-[11px] text-champagne-muted font-mono truncate">
                    {sessionShort || "initializing"}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-champagne-muted pt-1.5 border-t border-border-subtle">
                <span className="inline-flex items-center gap-1">
                  <Lock className="w-3 h-3 text-success" />
                  <span>SSRF &amp; formula guard</span>
                </span>
              </div>

              {rateLimit && (
                <div className="flex items-center justify-between text-[11px] pt-1 border-t border-border-subtle">
                  <span className="text-champagne-muted">Hourly quota</span>
                  <span className="text-brass font-medium tabular-nums">
                    {rateLimit.remaining}/{rateLimit.limit} left
                  </span>
                </div>
              )}
            </div>
          )}

          <div className={`flex ${compact ? "flex-col gap-1.5" : "items-center gap-1.5"}`}>
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              className={`h-8 rounded-xl border border-border-warm bg-elevated hover:border-brass/50 text-champagne transition-colors cursor-pointer flex items-center justify-center gap-1.5 text-xs font-medium ${
                compact ? "w-full" : "flex-1 px-2"
              }`}
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5 text-brass shrink-0" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-brass shrink-0" />
              )}
              {!compact && <span>{theme === "dark" ? "Light" : "Dark"}</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                onResetSession();
                if (isMobileDrawer) onCloseMobile();
              }}
              disabled={isResetting || totalContacts === 0}
              title="Reset Session"
              aria-label="Reset Session"
              className={`h-8 rounded-xl border border-border-warm text-champagne-muted hover:text-error hover:border-error/40 hover:bg-error/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium ${
                compact ? "w-full" : "flex-1 px-2"
              }`}
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              {!compact && <span>{isResetting ? "Clearing" : "Reset"}</span>}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop fixed left rail */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen z-30 transition-[width] duration-200 ${
          collapsed ? "w-[68px]" : "w-[244px]"
        }`}
      >
        {content(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[264px] max-w-[84vw] h-full shadow-2xl">
            {content(true)}
          </aside>
        </div>
      )}
    </>
  );
}
