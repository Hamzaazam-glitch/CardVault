"use client";

import React, { useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Image as ImageIcon, ArrowUpRight, Loader2, CheckCircle2, AlertOctagon } from "lucide-react";
import ThreeCanvas from "@/components/ThreeCanvas";
import DashboardSidebar, { DashboardView } from "@/components/DashboardSidebar";
import TopCommandBar from "@/components/TopCommandBar";
import OverviewDashboard from "@/components/OverviewDashboard";
import UploadZone from "@/components/UploadZone";
import ProcessingTracker from "@/components/ProcessingTracker";
import ReviewTable from "@/components/ReviewTable";
import ExportBar from "@/components/ExportBar";
import { ToastProvider, useToast } from "@/components/Toast";
import { exportToExcel } from "@/utils/exportUtils";
import { BackendRecord, CardItem, ExtractedCardData, FieldConfidence, SourceType } from "@/types/extractor";
import {
  deleteAllRecords,
  deleteSingleRecord,
  extractFromImageId,
  generateUUID,
  getHealth,
  getOrCreateSessionId,
  getRecords,
  normalizeConfidence,
  patchRecord,
  PatchRecordFields,
  RateLimitState,
  RecordConflictError,
  subscribeRateLimit,
  uploadCardImage,
} from "@/services/extractorService";

function restoreBackendRecordToItem(existing: CardItem, record: BackendRecord): CardItem {
  const previewUrl =
    existing.previewUrl && existing.previewUrl.startsWith("blob:")
      ? existing.previewUrl
      : record.storage_url || "";

  const confidence = normalizeConfidence(record.confidence);

  return {
    ...existing,
    imageId: record.image_id,
    fileName: existing.fileName || (record.image_id ? record.image_id.slice(0, 8) : "restored"),
    previewUrl,
    storageUrl: record.storage_url,
    status: "done",
    isReviewed: Boolean(record.reviewed),
    isEdited: false,
    sourceType: record.source_type || existing.sourceType || "card",
    saveStatus: existing.saveStatus === "failed" ? "failed" : "idle",
    saveError: existing.saveError,
    errorMessage: undefined,
    data: {
      image_id: record.image_id,
      company_name: record.company_name,
      email: record.email,
      phone: record.phone,
      website: record.website,
      confidence,
      source_type: record.source_type,
      vision_used: Boolean(record.vision_used),
      enriched_fields: record.enriched_fields || [],
      is_duplicate: Boolean(record.is_duplicate),
      duplicate_of: record.duplicate_of ?? null,
    },
  };
}

function mergeBackendRecords(prevItems: CardItem[], records: BackendRecord[]): CardItem[] {
  // Map current items by image_id (support both item.imageId set during upload and item.data.image_id)
  const existingByImageId = new Map<string, CardItem>();
  for (const item of prevItems) {
    const imgId = item.imageId || item.data?.image_id;
    if (imgId) {
      existingByImageId.set(imgId, item);
    }
  }

  const incomingImageIds = new Set<string>();

  // Build list of records from backend (newest first)
  const mergedBackendItems: CardItem[] = records.map((record) => {
    incomingImageIds.add(record.image_id);
    const existing = existingByImageId.get(record.image_id);

    // If item in current session is queued/processing or has unsaved/failed/saving edits, keep current state
    if (
      existing &&
      (existing.status === "queued" ||
        existing.status === "processing" ||
        existing.saveStatus === "saving" ||
        existing.saveStatus === "failed")
    ) {
      return existing;
    }

    if (existing) {
      return restoreBackendRecordToItem(existing, record);
    }

    return {
      id: generateUUID(),
      imageId: record.image_id,
      fileName: record.image_id ? record.image_id.slice(0, 8) : "restored",
      fileSize: 0,
      fileType: "image/jpeg",
      previewUrl: record.storage_url || "",
      storageUrl: record.storage_url,
      isRestored: true,
      status: "done",
      isReviewed: Boolean(record.reviewed),
      sourceType: record.source_type || "card",
      saveStatus: "idle",
      createdAt: Date.now(),
      data: {
        image_id: record.image_id,
        company_name: record.company_name,
        email: record.email,
        phone: record.phone,
        website: record.website,
        confidence: record.confidence,
        source_type: record.source_type,
        vision_used: Boolean(record.vision_used),
        enriched_fields: record.enriched_fields || [],
        is_duplicate: Boolean(record.is_duplicate),
        duplicate_of: record.duplicate_of ?? null,
      },
    };
  });

  // Also keep any active items in current session not yet in backend (e.g. queued or failed before upload)
  const unpersistedSessionItems = prevItems.filter((i) => {
    const imgId = i.imageId || i.data?.image_id;
    return !imgId || !incomingImageIds.has(imgId);
  });

  return [...unpersistedSessionItems, ...mergedBackendItems];
}

function revokeIfBlob(url?: string | null) {
  if (url && typeof url === "string" && url.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore if already revoked or invalid
    }
  }
}

function CardVaultApp() {
  const [items, setItems] = useState<CardItem[]>([]);
  const itemsRef = React.useRef<CardItem[]>(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // Revoke all active blob URLs on unmount to prevent browser memory leaks
  React.useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        revokeIfBlob(item.previewUrl);
      }
    };
  }, []);

  const patchQueuesRef = React.useRef<
    Map<
      string,
      {
        inFlight: boolean;
        queuedFields: PatchRecordFields | null;
      }
    >
  >(new Map());
  const processingIdsRef = React.useRef<Set<string>>(new Set());
  const extractLockRef = React.useRef<boolean>(false);

  const [isExtractLocked, setIsExtractLocked] = useState(false);
  const [lockedRowId, setLockedRowId] = useState<string | null>(null);
  const lockedRowTimerRef = React.useRef<NodeJS.Timeout | null>(null);

  const [isExtractingAll, setIsExtractingAll] = useState(false);
  const [isRetryingFailed, setIsRetryingFailed] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isLoadingSamples, setIsLoadingSamples] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isQuickExporting, setIsQuickExporting] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [llmProvider, setLlmProvider] = useState<string | undefined>(undefined);
  const [isHealthy, setIsHealthy] = useState<boolean | null>(null);
  const [sessionShort, setSessionShort] = useState<string>("");
  const [rateLimit, setRateLimit] = useState<RateLimitState | null>(null);
  const [activeView, setActiveView] = useState<DashboardView>("overview");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const { showToast } = useToast();

  React.useEffect(() => {
    return subscribeRateLimit((next) => setRateLimit(next));
  }, []);

  React.useEffect(() => {
    const sid = getOrCreateSessionId();
    if (sid) setSessionShort(sid.slice(0, 12));
    void getHealth().then((h) => {
      if (h) {
        setIsHealthy(h.status === "ok");
        setLlmProvider(h.llm_provider);
      } else {
        setIsHealthy(false);
      }
    });
  }, []);

  React.useEffect(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("expo_theme") : null;
    if (saved === "light" || saved === "dark") {
      setTheme(saved);
      document.documentElement.classList.toggle("light", saved === "light");
    }
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      document.documentElement.classList.toggle("light", next === "light");
      try {
        localStorage.setItem("expo_theme", next);
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  React.useEffect(() => {
    return () => {
      if (lockedRowTimerRef.current) {
        clearTimeout(lockedRowTimerRef.current);
      }
    };
  }, []);

  // Initial fetch on mount with image_id deduplication
  React.useEffect(() => {
    let active = true;
    getRecords()
      .then((records) => {
        if (!active) return;
        setItems((prev) => mergeBackendRecords(prev, records));
      })
      .catch((err: unknown) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : "Could not load saved records";
        showToast({
          type: "error",
          title: "Could not load saved records",
          description: `${msg}. You can continue uploading or click Refresh to retry.`,
        });
      })
      .finally(() => {
        if (active) setIsInitialLoading(false);
      });

  return () => {
      active = false;
    };
  }, [showToast]);

  // Manual refresh handler
  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const records = await getRecords();
      setItems((prev) => mergeBackendRecords(prev, records));
      showToast({
        type: "success",
        title: "Records Refreshed",
        description: `Loaded ${records.length} saved record${records.length === 1 ? "" : "s"} from backend.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not load saved records";
      showToast({
        type: "error",
        title: "Could not load saved records",
        description: `${msg}. You can continue uploading or click Refresh to retry.`,
      });
    } finally {
      setIsRefreshing(false);
    }
  }, [showToast]);

  // Add files to queue (non-blocking)
  const handleAddFiles = useCallback((files: File[]) => {
    const newItems: CardItem[] = files.map((file) => ({
      id: generateUUID(),
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      previewUrl: URL.createObjectURL(file),
      file: file,
      status: "queued",
      sourceType: "card",
      saveStatus: "idle",
      data: null,
      isReviewed: false,
      createdAt: Date.now(),
    }));

    setItems((prev) => [...prev, ...newItems]);
    showToast({
      type: "info",
      title: "Images Added to Queue",
      description: `Added ${newItems.length} image${newItems.length > 1 ? "s" : ""} ready for extraction.`,
    });
  }, [showToast]);

  // Remove item
  const handleRemoveItem = useCallback((id: string) => {
    const item = itemsRef.current.find((i) => i.id === id);
    if (item?.previewUrl) {
      revokeIfBlob(item.previewUrl);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Permanently clear all records on backend & reset UI state
  const handleConfirmResetAll = useCallback(async () => {
    setIsResetting(true);
    try {
      const deleted = await deleteAllRecords();
      for (const item of itemsRef.current) {
        revokeIfBlob(item.previewUrl);
      }
      patchQueuesRef.current.clear();
      processingIdsRef.current.clear();
      setItems([]);
      setShowResetModal(false);
      try {
        const savedTheme = localStorage.getItem("expo_theme");
        const savedSession = localStorage.getItem("cardvault_session_id");
        localStorage.clear();
        sessionStorage.clear();
        if (savedTheme) localStorage.setItem("expo_theme", savedTheme);
        if (savedSession) localStorage.setItem("cardvault_session_id", savedSession);
      } catch {
        // ignore storage restrictions
      }
      showToast({
        type: "success",
        title: "Workspace Reset",
        description: `Permanently deleted ${deleted} record${deleted === 1 ? "" : "s"} from server.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to reset server records";
      showToast({
        type: "error",
        title: "Reset Failed",
        description: msg,
      });
    } finally {
      setIsResetting(false);
    }
  }, [showToast]);

  // Process a single card (called sequentially or on retry)
  const processCard = useCallback(
    async (itemId: string, isRetry = false) => {
      // A2: Per-item in-flight guard: no second /extract or /upload for an item already queued/processing
      if (processingIdsRef.current.has(itemId)) {
        return;
      }

      const itemBefore = itemsRef.current.find((i) => i.id === itemId);
      if (!itemBefore) return;
      if (!isRetry && itemBefore.status === "processing") return;
      if (isRetry && (itemBefore.status === "processing" || itemBefore.status === "queued")) return;

      processingIdsRef.current.add(itemId);

      let imageId: string | undefined = itemBefore.imageId || itemBefore.data?.image_id;

      try {
        const currentItem = itemsRef.current.find((i) => i.id === itemId);
        if (!currentItem) return;

        imageId = currentItem.imageId || currentItem.data?.image_id || imageId;

        if (isRetry) {
          // A3: if item has imageId, call GET /records first
          if (imageId) {
            let records: BackendRecord[];
            try {
              records = await getRecords();
            } catch {
              // A3: if GET /records itself fails, do NOT call /extract. Keep the row failed with a clear message
              setItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? {
                        ...item,
                        status: "failed",
                        errorMessage: "Could not check the server; try again",
                      }
                    : item
                )
              );
              showToast({
                type: "error",
                title: "Server Check Failed",
                description: "Could not check the server; try again.",
              });
              return;
            }

            const existingRecord = records.find((r) => r.image_id === imageId);
            if (existingRecord) {
              // Restore found record into the row (status Done) and do NOT call /extract
              setItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? restoreBackendRecordToItem(item, existingRecord)
                    : item
                )
              );
              showToast({
                type: "success",
                title: "Record Restored",
                description: "Card data was recovered from the server.",
              });
              return;
            }

            // A1: Retry and "Retry N Failed" call POST /extract only for items that have imageId AND no extracted data AND were never edited or reviewed. Never otherwise.
            if (currentItem.data !== null || currentItem.isEdited || currentItem.isReviewed) {
              showToast({
                type: "warning",
                title: "Extraction Blocked",
                description: "Cannot re-extract: item already has extracted data, user edits, or is marked reviewed.",
              });
              return;
            }
          } else {
            // A3: if the item has NO imageId, skip GET /records and do the normal upload + extract
            if (currentItem.isEdited || currentItem.isReviewed) {
              showToast({
                type: "warning",
                title: "Extraction Blocked",
                description: "Cannot re-extract: item was edited or marked reviewed.",
              });
              return;
            }
          }
        }

        // Set status to processing
        setItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? { ...item, status: "processing", errorMessage: undefined }
              : item
          )
        );

        const selectedSourceType = currentItem.sourceType || "card";

        if (!imageId) {
          // Step 1: Upload image file
          const input = currentItem.file || {
            name: currentItem.fileName,
            previewUrl: currentItem.previewUrl,
          };
          imageId = await uploadCardImage(input);

          // F2 amendment: set imageId on the item immediately after /upload resolves
          setItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? { ...item, imageId }
                : item
            )
          );
        }

        // Fresh check before POST /extract: must have imageId AND no extracted data AND never edited or reviewed
        const freshItem = itemsRef.current.find((i) => i.id === itemId);
        if (freshItem && (freshItem.data !== null || freshItem.isEdited || freshItem.isReviewed)) {
          setItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? {
                    ...item,
                    status: item.data ? "done" : "failed",
                    errorMessage: item.data
                      ? undefined
                      : "Extraction blocked: item was edited or reviewed before extraction.",
                  }
                : item
            )
          );
          return;
        }

        // Step 2: Extract data using imageId (only calls POST /extract)
        const res = await extractFromImageId(imageId, selectedSourceType);

        // Set status to done with data and preserve imageId
        setItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  imageId: res.image_id || imageId,
                  status: "done",
                  data: res,
                  sourceType: res.source_type || selectedSourceType,
                  saveStatus: "idle",
                  errorMessage: undefined,
                }
              : item
          )
        );
      } catch (err: unknown) {
        if (err instanceof RecordConflictError) {
          // B1 & B2 & B4: 409 Conflict Handling
          let recordToRestore = err.record;

          // B4: fallback if record is missing or malformed (e.g. missing image_id)
          if (!recordToRestore || !recordToRestore.image_id) {
            try {
              const allRecords = await getRecords();
              const matched = allRecords.find((r) => r.image_id === imageId);
              if (matched) {
                recordToRestore = matched;
              }
            } catch {
              // GET /records fallback failed
            }
          }

          if (recordToRestore && recordToRestore.image_id) {
            const currentLatest = itemsRef.current.find((i) => i.id === itemId);
            // B2: If row has data === null, ALWAYS restore from 409 record, even if isEdited/isReviewed flags are set.
            // Keep local state only when local data exists. A 409 must never set isEdited.
            if (currentLatest?.data !== null && currentLatest?.data !== undefined) {
              // Local data exists: preserve local state (data, isEdited, isReviewed), just mark status done
              setItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? {
                        ...item,
                        status: "done",
                        errorMessage: undefined,
                      }
                    : item
                )
              );
            } else {
              // data === null: ALWAYS restore from record
              setItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? restoreBackendRecordToItem(item, recordToRestore!)
                    : item
                )
              );
            }

            showToast({
              type: "info",
              title: "Record Already Exists",
              description: "Existing card data was recovered from the server.",
            });
            return;
          }

          // B4: Fallback could not find or restore record
          setItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? {
                    ...item,
                    status: "failed",
                    errorMessage: "Record conflict on server, but existing record could not be retrieved.",
                  }
                : item
            )
          );
          showToast({
            type: "error",
            title: "Recovery Failed",
            description: "Server has an existing record for this image, but it could not be retrieved.",
          });
          return;
        }

        const msg = err instanceof Error ? err.message : "OCR Processing failed";
        // If /upload succeeded but /extract failed, imageId is already retained on the item
        setItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  status: "failed",
                  errorMessage: msg,
                }
              : item
          )
        );
      } finally {
        // A2 & B3: remove the id from processingIdsRef in a finally block (success, failure, abort)
        processingIdsRef.current.delete(itemId);
      }
    },
    [showToast]
  );

  // Extract All pending items (non-blocking, concurrency 1)
  const handleExtractAll = useCallback(async () => {
    if (isExtractingAll || extractLockRef.current) {
      showToast({
        type: "info",
        title: "Extraction in Progress",
        description: "Another extraction is running. Please wait for it to finish.",
      });
      return;
    }
    const queuedItems = itemsRef.current.filter((i) => i.status === "queued");
    if (queuedItems.length === 0) return;

    extractLockRef.current = true;
    setIsExtractLocked(true);
    setIsExtractingAll(true);

    try {
      // Process queued cards sequentially so local OCR CPU load remains smooth
      for (const item of queuedItems) {
        if (processingIdsRef.current.has(item.id)) continue;
        await processCard(item.id, false);
      }
    } finally {
      setIsExtractingAll(false);
      extractLockRef.current = false;
      setIsExtractLocked(false);
    }

    showToast({
      type: "success",
      title: "Batch Extraction Complete",
      description: "Finished processing card queue. Review any flagged rows below.",
    });
  }, [isExtractingAll, processCard, showToast]);

  // Retry a single card
  const handleRetryRow = useCallback(
    async (id: string) => {
      if (processingIdsRef.current.has(id)) return;
      if (extractLockRef.current) {
        setLockedRowId(id);
        if (lockedRowTimerRef.current) {
          clearTimeout(lockedRowTimerRef.current);
        }
        lockedRowTimerRef.current = setTimeout(() => {
          setLockedRowId(null);
        }, 2500);
        showToast({
          type: "info",
          title: "Extraction in Progress",
          description: "Another extraction is running. Please wait for it to finish.",
        });
        return;
      }

      extractLockRef.current = true;
      setIsExtractLocked(true);
      try {
        showToast({
          type: "info",
          title: "Retrying Extraction",
          description: "Checking server status and preparing retry...",
        });
        await processCard(id, true);
      } finally {
        extractLockRef.current = false;
        setIsExtractLocked(false);
      }
    },
    [processCard, showToast]
  );

  // Retry all failed cards (concurrency 1)
  const handleRetryFailed = useCallback(async () => {
    if (isRetryingFailed || extractLockRef.current) {
      showToast({
        type: "info",
        title: "Extraction in Progress",
        description: "Another extraction is running. Please wait for it to finish.",
      });
      return;
    }
    const failedItems = itemsRef.current.filter((i) => i.status === "failed");
    if (failedItems.length === 0) return;

    extractLockRef.current = true;
    setIsExtractLocked(true);
    setIsRetryingFailed(true);
    try {
      showToast({
        type: "info",
        title: "Retrying Failed Cards",
        description: `Re-processing ${failedItems.length} failed card${failedItems.length > 1 ? "s" : ""}...`,
      });

      for (const item of failedItems) {
        if (processingIdsRef.current.has(item.id)) continue;
        await processCard(item.id, true);
      }
    } finally {
      setIsRetryingFailed(false);
      extractLockRef.current = false;
      setIsExtractLocked(false);
    }
  }, [isRetryingFailed, processCard, showToast]);

  // Dispatch PATCH /records/{id} for inline edits with per-row in-flight queue (latest edit wins)
  const dispatchPatch = useCallback(
    async (rowId: string, newFields: PatchRecordFields) => {
      const currentItem = itemsRef.current.find((i) => i.id === rowId);
      if (!currentItem || currentItem.status !== "done" || !currentItem.data?.image_id) {
        return;
      }
      const imageId = currentItem.data.image_id;

      const queueEntry = patchQueuesRef.current.get(rowId);
      if (queueEntry?.inFlight) {
        // Already an in-flight PATCH for this row: merge latest edits into queue
        patchQueuesRef.current.set(rowId, {
          inFlight: true,
          queuedFields: {
            ...(queueEntry.queuedFields || {}),
            ...newFields,
            confidence: newFields.confidence || queueEntry.queuedFields?.confidence,
            reviewed: newFields.reviewed !== undefined ? newFields.reviewed : queueEntry.queuedFields?.reviewed,
          },
        });
        return;
      }

      // Mark in-flight
      patchQueuesRef.current.set(rowId, { inFlight: true, queuedFields: null });
      let fieldsToSend = { ...newFields };

      // Set row status to "saving"
      setItems((prev) =>
        prev.map((item) =>
          item.id === rowId ? { ...item, saveStatus: "saving", saveError: undefined } : item
        )
      );

      while (true) {
        try {
          await patchRecord(imageId, fieldsToSend);

          // Check if another edit arrived while this PATCH was in-flight
          const currentQueue = patchQueuesRef.current.get(rowId);
          if (currentQueue?.queuedFields && Object.keys(currentQueue.queuedFields).length > 0) {
            fieldsToSend = currentQueue.queuedFields;
            patchQueuesRef.current.set(rowId, { inFlight: true, queuedFields: null });
            continue; // Loop again to send the newest edits
          } else {
            // Mark saved
            patchQueuesRef.current.set(rowId, { inFlight: false, queuedFields: null });
            setItems((prev) =>
              prev.map((item) =>
                item.id === rowId ? { ...item, saveStatus: "saved", saveError: undefined } : item
              )
            );
            break;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "Failed to persist edits to backend";
          // F4 STATE-02: keep queued edits when a PATCH fails so Retry re-sends them
          const pending = patchQueuesRef.current.get(rowId)?.queuedFields;
          patchQueuesRef.current.set(rowId, {
            inFlight: false,
            queuedFields: {
              ...fieldsToSend,
              ...(pending || {}),
            },
          });
          setItems((prev) =>
            prev.map((item) =>
              item.id === rowId ? { ...item, saveStatus: "failed", saveError: msg } : item
            )
          );
          break;
        }
      }
    },
    []
  );

  // Inline edit field updater (for company_name, email, phone, website ONLY)
  // Clearing sends null with confidence 0.0. Edits send value with confidence 1.0. Full 4-key confidence always sent.
  const handleUpdateField = useCallback(
    (
      id: string,
      field: keyof Omit<ExtractedCardData, "confidence" | "image_id" | "source_type">,
      value: string
    ) => {
      const currentItem = itemsRef.current.find((i) => i.id === id);
      if (!currentItem || currentItem.status !== "done" || !currentItem.data?.image_id) {
        return;
      }

      const trimmedVal = value.trim();
      const isClearing = !trimmedVal;
      const targetValue = isClearing ? null : trimmedVal;
      const newConfidenceForField = isClearing ? 0.0 : 1.0;

      const currentConf = currentItem.data.confidence || {
        company_name: 0.0,
        email: 0.0,
        phone: 0.0,
        website: 0.0,
      };

      const updatedConfidence: FieldConfidence = {
        company_name: field === "company_name" ? newConfidenceForField : (currentConf.company_name ?? 0.0),
        email: field === "email" ? newConfidenceForField : (currentConf.email ?? 0.0),
        phone: field === "phone" ? newConfidenceForField : (currentConf.phone ?? 0.0),
        website: field === "website" ? newConfidenceForField : (currentConf.website ?? 0.0),
        ...(typeof currentConf.ocr_mean === "number" ? { ocr_mean: currentConf.ocr_mean } : {}),
        ...(typeof currentConf.ocr_min === "number" ? { ocr_min: currentConf.ocr_min } : {}),
      };

      // 1. Optimistic UI update: keep edit visible, set saving status, track isEdited
      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== id || !item.data) return item;
          return {
            ...item,
            isEdited: true,
            saveStatus: "saving",
            saveError: undefined,
            data: {
              ...item.data,
              [field]: targetValue,
              confidence: updatedConfidence,
            },
          };
        })
      );

      // 2. Dispatch PATCH for this field with targetValue (null if cleared) + full 4-key confidence
      dispatchPatch(id, {
        [field]: targetValue,
        confidence: updatedConfidence,
      });
    },
    [dispatchPatch]
  );

  // Retry saving a failed row edit (sends queued fields only with freshly rebuilt confidence)
  const handleRetrySave = useCallback(
    (id: string) => {
      const currentItem = itemsRef.current.find((i) => i.id === id);
      if (!currentItem || currentItem.status !== "done" || !currentItem.data?.image_id) {
        return;
      }

      const queueEntry = patchQueuesRef.current.get(id);
      const queued = queueEntry?.queuedFields;
      if (!queued || Object.keys(queued).length === 0) {
        return;
      }

      showToast({
        type: "info",
        title: "Retrying Save",
        description: `Re-sending edits for "${currentItem.fileName}" to backend...`,
      });

      // Always rebuild 4-key confidence from CURRENT item state (never from a stale queued copy)
      const currentConf = currentItem.data.confidence || {
        company_name: 0.0,
        email: 0.0,
        phone: 0.0,
        website: 0.0,
      };
      const rebuiltConfidence: FieldConfidence = {
        company_name: currentConf.company_name ?? 0.0,
        email: currentConf.email ?? 0.0,
        phone: currentConf.phone ?? 0.0,
        website: currentConf.website ?? 0.0,
        ...(typeof currentConf.ocr_mean === "number" ? { ocr_mean: currentConf.ocr_mean } : {}),
        ...(typeof currentConf.ocr_min === "number" ? { ocr_min: currentConf.ocr_min } : {}),
      };

      // Resend queued fields only (no guessing "edited fields") + rebuilt confidence
      const fieldsToResend: PatchRecordFields = {
        confidence: rebuiltConfidence,
      };
      if ("company_name" in queued) fieldsToResend.company_name = queued.company_name;
      if ("email" in queued) fieldsToResend.email = queued.email;
      if ("phone" in queued) fieldsToResend.phone = queued.phone;
      if ("website" in queued) fieldsToResend.website = queued.website;

      dispatchPatch(id, fieldsToResend);
    },
    [dispatchPatch, showToast]
  );

  // Update source type on queued or failed cards (re-used on extract/retry)
  const handleUpdateQueuedSourceType = useCallback((id: string, sourceType: SourceType) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        return {
          ...item,
          sourceType,
          data: item.data ? { ...item.data, source_type: sourceType } : null,
        };
      })
    );
  }, []);

  // Toggle reviewed status via PATCH { reviewed: true | false } only (independent of field queue)
  const handleToggleReviewed = useCallback(
    async (id: string) => {
      const currentItem = itemsRef.current.find((i) => i.id === id);
      if (!currentItem || currentItem.status !== "done") {
        return;
      }

      const nextReviewed = !currentItem.isReviewed;

      // 1. Optimistic UI update with saving pill
      setItems((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                isReviewed: nextReviewed,
                saveStatus: "saving",
                saveError: undefined,
              }
            : item
        )
      );

      // 2. Dispatch independent PATCH { reviewed: nextReviewed } if item has image_id
      const imageId = currentItem.data?.image_id;
      if (imageId) {
        try {
          await patchRecord(imageId, { reviewed: nextReviewed });
          setItems((prev) =>
            prev.map((item) =>
              item.id === id ? { ...item, saveStatus: "saved", saveError: undefined } : item
            )
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "Failed to update review status";
          setItems((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    isReviewed: !nextReviewed, // revert optimistic state on failure
                    saveStatus: "failed",
                    saveError: msg,
                  }
                : item
            )
          );
          showToast({
            type: "error",
            title: "Review Update Failed",
            description: msg,
          });
        }
      } else {
        setItems((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, saveStatus: "saved" } : item
          )
        );
      }
    },
    [showToast]
  );

  // 1-Click Sample Cards Demo
  const handleTrySamples = useCallback(async () => {
    if (isLoadingSamples || extractLockRef.current) return;
    setIsLoadingSamples(true);
    try {
      const sampleDefs = [
        { url: "/samples/novagrid-systems.png", name: "novagrid-systems.png" },
        { url: "/samples/kestrel-cloud-labs.png", name: "kestrel-cloud-labs.png" },
      ];
      const files = await Promise.all(
        sampleDefs.map(async (s) => {
          const res = await fetch(s.url);
          if (!res.ok) throw new Error(`Failed to load ${s.name}`);
          const blob = await res.blob();
          return new File([blob], s.name, { type: "image/png" });
        })
      );
      const newItems: CardItem[] = files.map((file) => ({
        id: generateUUID(),
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        previewUrl: URL.createObjectURL(file),
        file,
        status: "queued",
        sourceType: "card",
        saveStatus: "idle",
        data: null,
        isReviewed: false,
        createdAt: Date.now(),
      }));
      setItems((prev) => [...prev, ...newItems]);
      itemsRef.current = [...itemsRef.current, ...newItems];
      setActiveView("studio");

      extractLockRef.current = true;
      setIsExtractLocked(true);
      setIsExtractingAll(true);
      try {
        for (const item of newItems) {
          await processCard(item.id, false);
        }
      } finally {
        setIsExtractingAll(false);
        extractLockRef.current = false;
        setIsExtractLocked(false);
      }
      showToast({
        type: "success",
        title: "Sample cards extracted",
        description: "Open Contacts to inspect both fictional sample leads.",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not load sample cards";
      showToast({ type: "error", title: "Sample load failed", description: msg });
    } finally {
      setIsLoadingSamples(false);
    }
  }, [isLoadingSamples, processCard, showToast]);

  // Delete row (persists on backend if saved)
  const handleDeleteRow = useCallback(
    async (id: string) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (item?.previewUrl) {
        revokeIfBlob(item.previewUrl);
      }
      setItems((prev) => prev.filter((i) => i.id !== id));
      const backendId = item?.imageId || item?.data?.image_id;
      if (backendId) {
        try {
          await deleteSingleRecord(backendId);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "Backend delete failed";
          showToast({ type: "error", title: "Delete error", description: msg });
          return;
        }
      }
      showToast({
        type: "info",
        title: "Record deleted",
        description: "Removed from your session.",
      });
    },
    [showToast]
  );

  const handleQuickExportExcel = useCallback(async () => {
    setIsQuickExporting(true);
    try {
      const fresh = await getRecords();
      if (!fresh.length) {
        showToast({ type: "info", title: "No records to export", description: "Extract at least one card first." });
        return;
      }
      const res = await exportToExcel(fresh);
      showToast({ type: "success", title: "Excel exported", description: `Downloaded ${res.count} records (${res.filename}).` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Export failed";
      showToast({ type: "error", title: "Export failed", description: msg });
    } finally {
      setIsQuickExporting(false);
    }
  }, [showToast]);

  const handleGlobalSearchChange = useCallback((q: string) => {
    setGlobalSearch(q);
    if (q.trim() && activeView !== "contacts") {
      setActiveView("contacts");
    }
  }, [activeView]);

  const handleUploadClick = useCallback(() => {
    setActiveView("studio");
    setTimeout(() => {
      document.getElementById("card-file-input")?.click();
    }, 60);
  }, []);

  const doneItems = items.filter((i) => i.status === "done");
  const hasDoneOrFailed = items.some((i) => i.status === "done" || i.status === "failed");
  const engineLabel =
    llmProvider === "groq"
      ? "RapidOCR + Groq"
      : llmProvider === "gemini"
      ? "RapidOCR + Gemini"
      : llmProvider === "none"
      ? "RapidOCR + Rules"
      : isHealthy === false
      ? "Backend offline"
      : "Connecting...";

  const liveStudioItems = [...items].sort((a, b) => b.createdAt - a.createdAt).slice(0, 8);

  return (
    <div className="relative min-h-screen bg-app text-champagne flex font-sans">
      <ThreeCanvas />

      {/* Collapsible Left Navigation Rail */}
      <DashboardSidebar
        activeView={activeView}
        onSelectView={setActiveView}
        totalContacts={doneItems.length}
        isHealthy={isHealthy}
        engineLabel={engineLabel}
        sessionShort={sessionShort}
        rateLimit={rateLimit}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onResetSession={() => setShowResetModal(true)}
        isResetting={isResetting}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      {/* Right Main Workspace */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 min-h-screen">
        <TopCommandBar
          activeView={activeView}
          searchQuery={globalSearch}
          onSearchChange={handleGlobalSearchChange}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onUploadClick={handleUploadClick}
          onTrySamples={() => void handleTrySamples()}
          isLoadingSamples={isLoadingSamples}
          isExtracting={isExtractingAll || isExtractLocked}
          onQuickExportExcel={() => void handleQuickExportExcel()}
          canExport={doneItems.length > 0}
          isExporting={isQuickExporting}
        />

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-6">
          {isInitialLoading ? (
            <div className="rounded-2xl vault-panel p-5 space-y-3" aria-label="Loading records">
              <div className="h-4 w-48 rounded skeleton-line" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
                <div className="h-24 rounded-xl skeleton-line" />
                <div className="h-24 rounded-xl skeleton-line" />
                <div className="h-24 rounded-xl skeleton-line" />
                <div className="h-24 rounded-xl skeleton-line" />
              </div>
              <div className="h-44 rounded-xl skeleton-line" />
            </div>
          ) : (
            <AnimatePresence mode="wait">
              {activeView === "overview" && (
                <motion.div
                  key="overview"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                >
                  <OverviewDashboard
                    items={items}
                    onInspectContact={() => setActiveView("contacts")}
                    onOpenStudio={() => setActiveView("studio")}
                    onTrySamples={() => void handleTrySamples()}
                    isLoadingSamples={isLoadingSamples}
                    isExtracting={isExtractingAll || isExtractLocked}
                  />
                </motion.div>
              )}

              {activeView === "studio" && (
                <motion.div
                  key="studio"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start"
                >
                  {/* Left column: Dropzone + Live Tracker */}
                  <div className="xl:col-span-7 space-y-4 min-w-0">
                    <UploadZone
                      items={items}
                      onAddFiles={handleAddFiles}
                      onTrySamples={() => void handleTrySamples()}
                      isLoadingSamples={isLoadingSamples}
                      onRemoveItem={handleRemoveItem}
                      onExtractAll={handleExtractAll}
                      onUpdateSourceType={handleUpdateQueuedSourceType}
                      isExtracting={isExtractingAll || isExtractLocked}
                    />
                    {items.length > 0 && (
                      <ProcessingTracker
                        items={items}
                        onRetryFailed={handleRetryFailed}
                        isRetrying={isRetryingFailed || isExtractLocked}
                      />
                    )}
                  </div>

                  {/* Right column: Live Extracted Feed */}
                  <div className="xl:col-span-5 rounded-2xl vault-panel overflow-hidden min-w-0">
                    <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-champagne">Live extraction feed</h2>
                      {doneItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveView("contacts")}
                          className="inline-flex items-center gap-1 text-xs font-medium text-brass hover:text-brass-hover cursor-pointer"
                        >
                          <span>Open table</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {liveStudioItems.length === 0 ? (
                      <div className="px-4 py-12 text-center text-xs text-champagne-muted">
                        Results stream here as RapidOCR and Groq process each image.
                      </div>
                    ) : (
                      <ul className="divide-y divide-border-subtle max-h-[600px] overflow-y-auto">
                        {liveStudioItems.map((item) => {
                          const ocrMean = item.data?.confidence?.ocr_mean;
                          return (
                            <li key={item.id} className="p-3.5 flex items-start gap-3">
                              <div className="w-12 h-9 rounded-md overflow-hidden border border-border-warm bg-elevated shrink-0 flex items-center justify-center">
                                {item.previewUrl ? (
                                  /* eslint-disable-next-line @next/next/no-img-element */
                                  <img src={item.previewUrl} alt={item.fileName} className="w-full h-full object-cover" />
                                ) : (
                                  <ImageIcon className="w-3.5 h-3.5 text-champagne-muted" />
                                )}
                              </div>
                              <div className="flex-1 min-w-0 space-y-0.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-medium text-champagne truncate">
                                    {item.data?.company_name || item.fileName}
                                  </span>
                                  {item.status === "processing" && (
                                    <Loader2 className="w-3.5 h-3.5 text-brass animate-spin shrink-0" />
                                  )}
                                  {item.status === "done" && (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />
                                  )}
                                  {item.status === "failed" && (
                                    <AlertOctagon className="w-3.5 h-3.5 text-error shrink-0" />
                                  )}
                                </div>
                                {item.status === "done" && item.data ? (
                                  <div className="text-xs text-champagne-muted space-y-0.5">
                                    <div className="truncate">{item.data.email || "No email"}</div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="truncate">{item.data.phone || "No phone"}</span>
                                      {typeof ocrMean === "number" && (
                                        <span className="px-1.5 py-0.5 rounded text-[11px] bg-success/10 text-success border border-success/30 tabular-nums">
                                          OCR {Math.round(ocrMean * 100)}%
                                        </span>
                                      )}
                                      {item.data.is_duplicate && (
                                        <span className="px-1.5 py-0.5 rounded text-[11px] bg-warning/15 text-warning border border-warning/40">
                                          Duplicate
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                ) : item.status === "failed" ? (
                                  <div className="text-xs text-error truncate">
                                    {item.errorMessage || "Extraction failed"}
                                  </div>
                                ) : (
                                  <div className="text-xs text-champagne-muted">
                                    {item.status === "processing" ? "Running OCR and LLM..." : "Waiting in queue"}
                                  </div>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </motion.div>
              )}

              {activeView === "contacts" && (
                <motion.div
                  key="contacts"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-4"
                >
                  {hasDoneOrFailed ? (
                    <>
                      <ExportBar items={items} />
                      <ReviewTable
                        items={items}
                        onUpdateField={handleUpdateField}
                        onUpdateSourceType={handleUpdateQueuedSourceType}
                        onToggleReviewed={handleToggleReviewed}
                        onRetryRow={handleRetryRow}
                        onDeleteRow={handleDeleteRow}
                        onRetrySave={handleRetrySave}
                        lockedRowId={lockedRowId}
                        externalSearch={globalSearch}
                        onExternalSearchChange={setGlobalSearch}
                      />
                    </>
                  ) : (
                    <div className="rounded-2xl vault-panel border-dashed px-6 py-14 text-center space-y-3">
                      <p className="text-sm font-medium text-champagne">No contacts extracted yet</p>
                      <p className="text-xs text-champagne-muted">
                        Open Extractor Studio or run the 2 sample cards to populate this table.
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleTrySamples()}
                        disabled={isLoadingSamples || isExtractingAll}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl text-xs font-semibold bg-brass text-brass-ink hover:bg-brass-hover transition-colors cursor-pointer"
                      >
                        Try 2 Sample Cards
                      </button>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          )}
        </main>

        {/* Confirm Permanent Reset Modal */}
        {showResetModal && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="max-w-md w-full vault-modal rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-champagne">Reset session records?</h3>
              <p className="text-xs sm:text-sm text-champagne-muted leading-relaxed">
                This permanently deletes all saved records and images in your session. Reloading the page will keep the dashboard empty.
              </p>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowResetModal(false)}
                  disabled={isResetting}
                  className="h-9 px-3.5 rounded-lg text-xs font-medium bg-elevated border border-border-warm text-champagne cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmResetAll()}
                  disabled={isResetting}
                  className="h-9 px-4 rounded-lg text-xs font-semibold bg-error text-white cursor-pointer disabled:opacity-50"
                >
                  {isResetting ? "Deleting" : "Confirm Reset"}
                </button>
              </div>
            </div>
          </div>
        )}

        <footer className="border-t border-border-subtle vault-panel-strong border-x-0 border-b-0 py-4 px-6 text-center text-xs text-champagne-muted">
          <p>CardVault — RapidOCR + Groq Hybrid Studio</p>
        </footer>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <ToastProvider>
      <CardVaultApp />
    </ToastProvider>
  );
}
