"use client";

import React, { useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  AlertTriangle,
  AlertCircle,
  RotateCw,
  Search,
  Trash2,
  X,
  Maximize2,
  Loader2,
  Image as ImageIcon,
  Eye,
  Globe,
  Copy,
} from "lucide-react";
import { CardItem, ExtractedCardData, SourceType, TableFilter } from "@/types/extractor";
import { isAllFieldsNull } from "@/services/extractorService";

type EditableFieldKey = keyof Omit<
  ExtractedCardData,
  "confidence" | "image_id" | "source_type" | "vision_used" | "enriched_fields" | "is_duplicate" | "duplicate_of"
>;

interface ReviewTableProps {
  items: CardItem[];
  onUpdateField: (id: string, field: EditableFieldKey, value: string) => void;
  onUpdateSourceType?: (id: string, sourceType: SourceType) => void;
  onToggleReviewed: (id: string) => void;
  onRetryRow: (id: string) => void;
  onDeleteRow: (id: string) => void;
  onRetrySave?: (id: string) => void;
  lockedRowId?: string | null;
  externalSearch?: string;
  onExternalSearchChange?: (q: string) => void;
}

const LOW_CONF_THRESHOLD = 0.75;

function ConfidenceBadge({ score, label }: { score: number; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, score)) * 100);
  const tone =
    score >= 0.85
      ? "bg-success/10 text-success border-success/30"
      : score >= LOW_CONF_THRESHOLD
      ? "bg-brass/10 text-brass border-brass/30"
      : "bg-warning/10 text-warning border-warning/35";
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] border shrink-0 tabular-nums w-fit ${tone}`}
      title={`OCR confidence: ${pct}%`}
    >
      {label ? `${label} ${pct}%` : `${pct}%`}
    </span>
  );
}

export default function ReviewTable({
  items,
  onUpdateField,
  onUpdateSourceType,
  onToggleReviewed,
  onRetryRow,
  onDeleteRow,
  onRetrySave,
  lockedRowId,
  externalSearch,
  onExternalSearchChange,
}: ReviewTableProps) {
  const [editingCell, setEditingCell] = useState<{ id: string; field: string } | null>(null);
  const [tempValue, setTempValue] = useState<string>("");
  const [localSearch, setLocalSearch] = useState("");
  const searchQuery = externalSearch !== undefined ? externalSearch : localSearch;
  const setSearchQuery = onExternalSearchChange || setLocalSearch;
  const [activeFilter, setActiveFilter] = useState<TableFilter>("all");
  const [lightboxItemId, setLightboxItemId] = useState<string | null>(null);

  const doneOrFailedItems = items.filter((i) => i.status === "done" || i.status === "failed");
  const lightboxItem = lightboxItemId ? items.find((i) => i.id === lightboxItemId) ?? null : null;

  const filteredItems = doneOrFailedItems.filter((item) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
        item.fileName.toLowerCase().includes(q) ||
        (item.data?.company_name?.toLowerCase().includes(q) ?? false) ||
        (item.data?.email?.toLowerCase().includes(q) ?? false) ||
        (item.data?.phone?.toLowerCase().includes(q) ?? false) ||
        (item.data?.website?.toLowerCase().includes(q) ?? false);
      if (!match) return false;
    }

    if (activeFilter === "reviewed") return item.isReviewed;
    if (activeFilter === "duplicates") return Boolean(item.data?.is_duplicate);
    if (activeFilter === "needs_review") {
      if (item.status === "failed" || !item.isReviewed) return true;
      const d = item.data;
      return Boolean(d && (!d.company_name || !d.email || !d.phone || !d.website));
    }
    if (activeFilter === "unreadable") return isAllFieldsNull(item.data);
    return true;
  });

  const needsReviewCount = doneOrFailedItems.filter(
    (i) =>
      i.status === "failed" ||
      !i.isReviewed ||
      (i.data && (!i.data.company_name || !i.data.email || !i.data.phone || !i.data.website))
  ).length;
  const duplicatesCount = doneOrFailedItems.filter((i) => Boolean(i.data?.is_duplicate)).length;
  const reviewedCount = doneOrFailedItems.filter((i) => i.isReviewed).length;

  const commitEdit = (id: string, field: string) => {
    if (field === "company_name" || field === "email" || field === "phone" || field === "website") {
      onUpdateField(id, field, tempValue.trim());
    }
    setEditingCell(null);
  };

  if (items.length === 0) return null;

  return (
    <div className="space-y-3">
      {/* Command-bar filter & search toolbar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {(
            [
              { id: "all", label: `All (${doneOrFailedItems.length})` },
              { id: "needs_review", label: `Needs review (${needsReviewCount})` },
              { id: "duplicates", label: `Duplicates (${duplicatesCount})` },
              { id: "reviewed", label: `Reviewed (${reviewedCount})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveFilter(tab.id)}
              className={`h-8 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors cursor-pointer border tabular-nums ${
                activeFilter === tab.id
                  ? "bg-brass text-brass-ink border-brass font-semibold"
                  : "bg-surface text-champagne-muted hover:text-champagne border-border-warm"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative min-w-[240px]">
          <Search className="w-3.5 h-3.5 text-champagne-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search company, email, phone..."
            className="w-full h-8 pl-8 pr-8 text-xs rounded-lg bg-surface border border-border-warm text-champagne placeholder:text-champagne-muted/70 focus:outline-none focus:border-brass"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-champagne-muted hover:text-champagne cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="rounded-2xl vault-panel overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-border-warm bg-elevated text-champagne-muted font-medium text-xs">
                <th scope="col" className="py-2.5 px-2 w-10 text-center">Done</th>
                <th scope="col" className="py-2.5 px-2.5 w-44">Card</th>
                <th scope="col" className="py-2.5 px-2.5 min-w-[125px]">Company</th>
                <th scope="col" className="py-2.5 px-2.5 min-w-[165px]">Email</th>
                <th scope="col" className="py-2.5 px-2.5 min-w-[125px]">Phone</th>
                <th scope="col" className="py-2.5 px-2.5 min-w-[130px]">Website</th>
                <th scope="col" className="py-2.5 px-2 w-16">Source</th>
                <th scope="col" className="py-2.5 px-2 w-11 text-center">Del</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-border-subtle">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-champagne-muted text-sm">
                    No records match the current filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => {
                  const isDone = item.status === "done";
                  const isFailed = item.status === "failed";
                  const data = item.data;
                  const isUnreadable = isAllFieldsNull(data);
                  const isEditable = isDone && Boolean(data?.image_id);
                  const enrichedSet = new Set(data?.enriched_fields || []);

                  return (
                    <React.Fragment key={item.id}>
                      {isUnreadable && isDone && (
                        <tr className="bg-warning/10">
                          <td colSpan={8} className="py-2 px-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-warning">
                              <div className="flex items-center gap-2 font-medium">
                                <AlertTriangle className="w-4 h-4 shrink-0" />
                                <span>All extracted fields are empty. Enter details manually or retry OCR.</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => onRetryRow(item.id)}
                                disabled={item.status === "processing" || lockedRowId === item.id}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-warning text-white font-medium text-xs cursor-pointer disabled:opacity-50"
                              >
                                <RotateCw className="w-3 h-3" />
                                <span>{lockedRowId === item.id ? "Busy" : "Retry OCR"}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}

                      <tr
                        className={`group transition-colors ${
                          item.isReviewed
                            ? "bg-elevated/35 hover:bg-elevated/65"
                            : isUnreadable
                            ? "bg-error/5 hover:bg-error/10"
                            : "hover:bg-elevated/40"
                        }`}
                      >
                        <td className="py-2.5 px-2 text-center align-middle">
                          <input
                            id={`review-check-${item.id}`}
                            type="checkbox"
                            checked={item.isReviewed}
                            onChange={() => onToggleReviewed(item.id)}
                            disabled={!isDone}
                            aria-label={`Mark ${item.fileName} reviewed`}
                            className="w-4 h-4 rounded border-border-warm accent-brass cursor-pointer disabled:opacity-40"
                          />
                        </td>

                        <td className="py-2.5 px-2.5 align-middle">
                          <div className="flex items-center gap-2">
                            <ThumbnailCell
                              previewUrl={item.previewUrl}
                              fileName={item.fileName}
                              onZoom={() => setLightboxItemId(item.id)}
                            />
                            <div className="flex flex-col gap-1 min-w-0">
                              <span className="text-xs font-medium text-champagne truncate max-w-[100px]" title={item.fileName}>
                                {item.fileName}
                              </span>
                              <div className="flex flex-wrap items-center gap-1">
                                {isDone && typeof data?.confidence?.ocr_mean === "number" && (
                                  <ConfidenceBadge score={data.confidence.ocr_mean} label="OCR" />
                                )}
                                {isDone && data?.vision_used && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-info/10 text-info border border-info/30"
                                    title="Vision fallback was used"
                                  >
                                    <Eye className="w-2.5 h-2.5" />
                                    <span>Vision</span>
                                  </span>
                                )}
                                {isDone && data?.is_duplicate && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-warning/15 text-warning border border-warning/40"
                                    title={
                                      data.duplicate_of
                                        ? `Possible duplicate of ${data.duplicate_of.slice(0, 8)}`
                                        : "Possible duplicate company or contact"
                                    }
                                  >
                                    <Copy className="w-2.5 h-2.5" />
                                    <span>Duplicate</span>
                                  </span>
                                )}
                              </div>
                              {item.saveStatus === "saving" && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-brass">
                                  <Loader2 className="w-3 h-3 animate-spin" /> Saving
                                </span>
                              )}
                              {item.saveStatus === "saved" && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-success">
                                  <Check className="w-3 h-3" /> Saved
                                </span>
                              )}
                              {item.saveStatus === "failed" && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-error" title={item.saveError}>
                                  <AlertCircle className="w-3 h-3 shrink-0" />
                                  <span className="truncate max-w-[110px]">Unsaved</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onRetrySave?.(item.id);
                                    }}
                                    className="underline cursor-pointer"
                                  >
                                    Retry
                                  </button>
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {isFailed ? (
                          <td colSpan={5} className="py-3 px-4 align-middle">
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-error/10 border border-error/30 text-error text-xs">
                              <span>{item.errorMessage || "Extraction failed."}</span>
                              <div className="flex items-center gap-2 shrink-0">
                                <select
                                  value={item.sourceType || "card"}
                                  onChange={(e) => onUpdateSourceType?.(item.id, e.target.value as SourceType)}
                                  className="bg-surface border border-border-warm rounded px-2 py-1 text-xs text-champagne cursor-pointer"
                                >
                                  <option value="card">Card</option>
                                  <option value="paper">Paper flyer</option>
                                  <option value="panaflex">Panaflex</option>
                                </select>
                                <button
                                  type="button"
                                  onClick={() => onRetryRow(item.id)}
                                  disabled={item.status === "processing" || lockedRowId === item.id}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-error text-white font-medium cursor-pointer disabled:opacity-50"
                                >
                                  <RotateCw className="w-3 h-3" />
                                  <span>{lockedRowId === item.id ? "Busy" : "Retry"}</span>
                                </button>
                              </div>
                            </div>
                          </td>
                        ) : (
                          <>
                            {(
                              [
                                { key: "company_name", placeholder: "Enter company" },
                                { key: "email", placeholder: "Enter email" },
                                { key: "phone", placeholder: "Enter phone" },
                                { key: "website", placeholder: "Enter website" },
                              ] as const
                            ).map((col) => (
                              <td key={col.key} className="py-2.5 px-2 align-middle">
                                <EditableCell
                                  value={data?.[col.key] ?? null}
                                  confidence={data?.confidence?.[col.key]}
                                  isWebEnriched={enrichedSet.has(col.key)}
                                  isEditing={editingCell?.id === item.id && editingCell?.field === col.key}
                                  isEditable={isEditable}
                                  tempValue={tempValue}
                                  placeholder={col.placeholder}
                                  onStartEdit={(val) => {
                                    setEditingCell({ id: item.id, field: col.key });
                                    setTempValue(val ?? "");
                                  }}
                                  onChangeTempValue={setTempValue}
                                  onCommit={() => commitEdit(item.id, col.key)}
                                  onCancel={() => setEditingCell(null)}
                                />
                              </td>
                            ))}
                          </>
                        )}

                        <td className="py-2.5 px-2 align-middle">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-medium bg-elevated text-champagne-muted border border-border-subtle capitalize">
                            {data?.source_type || item.sourceType || "card"}
                          </span>
                        </td>

                        <td className="py-2.5 px-2 text-center align-middle">
                          <button
                            type="button"
                            onClick={() => onDeleteRow(item.id)}
                            className="p-1.5 rounded-md text-champagne-muted hover:text-error hover:bg-error/10 transition-colors cursor-pointer"
                            title="Delete record"
                            aria-label={`Delete ${item.fileName}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Split Lightbox Preview + Quick Inline Edit Modal (portaled above sidebar stacking context) */}
      {lightboxItem && typeof document !== "undefined" && createPortal(
        <LightboxEditorModal
          item={lightboxItem}
          onClose={() => setLightboxItemId(null)}
          onSaveField={(field, value) => onUpdateField(lightboxItem.id, field, value)}
        />,
        document.body
      )}
    </div>
  );
}

function LightboxEditorModal({
  item,
  onClose,
  onSaveField,
}: {
  item: CardItem;
  onClose: () => void;
  onSaveField: (field: EditableFieldKey, value: string) => void;
}) {
  const [draft, setDraft] = useState({
    company_name: item.data?.company_name ?? "",
    email: item.data?.email ?? "",
    phone: item.data?.phone ?? "",
    website: item.data?.website ?? "",
  });
  const canEdit = item.status === "done" && Boolean(item.data?.image_id);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${item.fileName}`}
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-4xl w-full vault-modal rounded-2xl overflow-hidden grid grid-cols-1 md:grid-cols-12"
      >
        <div className="md:col-span-7 bg-elevated p-4 flex items-center justify-center min-h-[260px]">
          {item.previewUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={item.previewUrl}
              alt={item.fileName}
              className="max-h-[70vh] w-auto object-contain rounded-lg"
            />
          ) : (
            <ImageIcon className="w-10 h-10 text-champagne-muted/60" />
          )}
        </div>

        <div className="md:col-span-5 p-5 flex flex-col justify-between gap-4 border-t md:border-t-0 md:border-l border-border-warm">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-champagne truncate">{item.fileName}</h3>
                <p className="text-xs text-champagne-muted mt-0.5">
                  Verify and edit fields directly against the image.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-md text-champagne-muted hover:text-champagne hover:bg-elevated cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              {(
                [
                  { key: "company_name", label: "Company name" },
                  { key: "email", label: "Email" },
                  { key: "phone", label: "Phone" },
                  { key: "website", label: "Website" },
                ] as const
              ).map((field) => (
                <label key={field.key} className="block space-y-1">
                  <span className="text-xs font-medium text-champagne-muted">{field.label}</span>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={draft[field.key]}
                    onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    onBlur={() => {
                      const prevVal = item.data?.[field.key] ?? "";
                      if (canEdit && draft[field.key].trim() !== prevVal) {
                        onSaveField(field.key, draft[field.key].trim());
                      }
                    }}
                    className="w-full h-9 px-3 text-xs rounded-lg bg-elevated border border-border-warm text-champagne focus:outline-none focus:border-brass disabled:opacity-50"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border-subtle">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-xl text-xs font-semibold bg-brass text-brass-ink hover:bg-brass-hover transition-colors cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface EditableCellProps {
  value: string | null;
  confidence?: number;
  isWebEnriched?: boolean;
  isEditing: boolean;
  isEditable?: boolean;
  tempValue: string;
  placeholder: string;
  onStartEdit: (val: string | null) => void;
  onChangeTempValue: (val: string) => void;
  onCommit: () => void;
  onCancel?: () => void;
}

function EditableCell({
  value,
  confidence,
  isWebEnriched,
  isEditing,
  isEditable = true,
  tempValue,
  placeholder,
  onStartEdit,
  onChangeTempValue,
  onCommit,
  onCancel,
}: EditableCellProps) {
  const isEmpty = !value || value.trim() === "";
  const isLowConf =
    !isEmpty &&
    !isWebEnriched &&
    typeof confidence === "number" &&
    confidence > 0 &&
    confidence < LOW_CONF_THRESHOLD;
  const doneRef = React.useRef(false);

  React.useEffect(() => {
    if (isEditing) doneRef.current = false;
  }, [isEditing]);

  if (isEditing) {
    return (
      <input
        type="text"
        value={tempValue}
        onChange={(e) => onChangeTempValue(e.target.value)}
        onBlur={() => {
          if (!doneRef.current) {
            doneRef.current = true;
            onCommit();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!doneRef.current) {
              doneRef.current = true;
              onCommit();
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            doneRef.current = true;
            onCancel?.();
          }
        }}
        autoFocus
        placeholder={placeholder}
        className="w-full h-8 px-2.5 text-xs rounded-md bg-elevated border border-brass text-champagne focus:outline-none"
      />
    );
  }

  return (
    <div
      tabIndex={isEditable ? 0 : -1}
      role="button"
      onClick={() => isEditable && onStartEdit(value)}
      onKeyDown={(e) => {
        if (!isEditable) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onStartEdit(value);
        }
      }}
      className={`px-2 py-1.5 rounded-md border flex items-center justify-between gap-1.5 transition-colors ${
        !isEditable
          ? "border-transparent opacity-75 cursor-default"
          : isEmpty
          ? "border-dashed border-warning/45 bg-warning/5 hover:border-warning cursor-pointer"
          : isLowConf
          ? "border-warning/35 bg-warning/5 hover:border-warning text-champagne cursor-pointer"
          : "border-transparent hover:border-border-warm hover:bg-elevated/60 text-champagne cursor-pointer"
      }`}
      title={
        isWebEnriched
          ? "Filled from official website — verify before export"
          : isLowConf
          ? `Low confidence (${Math.round((confidence ?? 0) * 100)}%) — verify before export`
          : isEmpty
          ? "Missing field — click to enter"
          : "Click to edit inline"
      }
    >
      {isEmpty ? (
        <span className="text-xs text-champagne-muted/70 italic">{placeholder}</span>
      ) : (
        <span className="truncate">{value}</span>
      )}

      {!isEmpty && isWebEnriched ? (
        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium bg-info/10 text-info border border-info/30 shrink-0">
          <Globe className="w-2.5 h-2.5" />
          <span>Web enriched</span>
        </span>
      ) : isLowConf && typeof confidence === "number" ? (
        <ConfidenceBadge score={confidence} />
      ) : null}
    </div>
  );
}

function ThumbnailCell({
  previewUrl,
  fileName,
  onZoom,
}: {
  previewUrl: string;
  fileName: string;
  onZoom: () => void;
}) {
  const [imgError, setImgError] = useState(false);
  const hasImage = Boolean(previewUrl) && !imgError;

  return (
    <button
      type="button"
      onClick={onZoom}
      className={`relative w-11 h-8 rounded-md overflow-hidden border border-border-warm bg-elevated shrink-0 cursor-pointer group/thumb hover:border-brass transition-colors ${
        hasImage ? "" : "flex items-center justify-center"
      }`}
      title="Open preview and edit fields"
      aria-label={`Preview ${fileName}`}
    >
      {hasImage ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewUrl}
            alt={fileName}
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-black/45 opacity-0 group-hover/thumb:opacity-100 flex items-center justify-center transition-opacity">
            <Maximize2 className="w-3.5 h-3.5 text-white" />
          </div>
        </>
      ) : (
        <ImageIcon className="w-4 h-4 text-champagne-muted/60" />
      )}
    </button>
  );
}
