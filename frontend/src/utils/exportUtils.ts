/* eslint-disable @typescript-eslint/no-explicit-any */
import writeXlsxFile from "write-excel-file/browser";
import { CardItem, ExtractedCardData } from "@/types/extractor";

export interface ExportOptions {
  onlyReviewed?: boolean;
}

export interface ExportedCardRecord {
  "Company Name": string;
  Email: string;
  Phone: string;
  Website: string;
  "Source Type": string;
  Reviewed: string;
  "File Name": string;
  "Image ID": string;
}

interface ReviewableLike {
  isReviewed?: boolean;
  reviewed?: boolean;
  data?: {
    isReviewed?: boolean;
    reviewed?: boolean;
  } | null;
}

const FORMULA_PREFIXES = new Set(["=", "+", "-", "@", "\t", "\r"]);
const SAFE_PHONE_RE = /^[+\-][\d\s().\-/,;extEXTx]+$/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236).
 * For CSV, prefixes leading formula characters with "'" (Excel renders '+92...' cleanly as text).
 * For native XLSX string cells, keeps '+92...' literal (type: String prevents formula evaluation)
 * while still prefixing other formula triggers.
 */
export function neutralizeFormulaCell(val: string, mode: "csv" | "xlsx" = "csv"): string {
  if (!val || !FORMULA_PREFIXES.has(val[0])) return val;
  if (mode === "xlsx" && (val[0] === "+" || val[0] === "-") && SAFE_PHONE_RE.test(val)) {
    return val;
  }
  return `'${val}`;
}

/**
 * Checks whether an item or record has been marked as reviewed.
 * Supports CardItem (isReviewed), BackendRecord (reviewed), and nested data equivalents.
 */
export function isItemReviewed(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const candidate = item as ReviewableLike;
  return Boolean(
    candidate.isReviewed ??
      candidate.reviewed ??
      candidate.data?.isReviewed ??
      candidate.data?.reviewed ??
      false
  );
}

/**
 * Strips null, undefined, "N/A", "null", "undefined", "—", etc. to a truly empty string.
 */
export function cleanExportField(val: unknown): string {
  if (val === null || val === undefined) return "";
  const str = String(val).trim();
  const lower = str.toLowerCase();
  if (
    lower === "null" ||
    lower === "undefined" ||
    lower === "n/a" ||
    lower === "na" ||
    lower === "none" ||
    lower === "—" ||
    lower === "--" ||
    lower === "-"
  ) {
    return "";
  }
  return str;
}

/**
 * Prepares clean, structured card data for CSV and Excel export.
 */
export function prepareExportData(
  items: (CardItem | ExtractedCardData | any)[],
  options: ExportOptions = {}
): ExportedCardRecord[] {
  if (!Array.isArray(items)) return [];

  const eligibleItems = items.filter((item) => {
    if (!item) return false;
    if ("status" in item && item.status && item.status !== "done") {
      return false;
    }
    if (options.onlyReviewed && !isItemReviewed(item)) {
      return false;
    }
    return true;
  });

  return eligibleItems.map((item) => {
    const data: Partial<ExtractedCardData> = item.data ?? item;

    const companyName = cleanExportField(data.company_name ?? item.company_name);
    const email = cleanExportField(data.email ?? item.email);
    const phone = cleanExportField(data.phone ?? item.phone);
    const website = cleanExportField(data.website ?? item.website);
    const sourceType = cleanExportField(data.source_type ?? item.source_type ?? "card") || "card";
    const isReviewed = isItemReviewed(item);

    const rawImageId = String(data.image_id ?? item.image_id ?? item.id ?? "");
    const imageId = cleanExportField(rawImageId);
    const shortId = rawImageId ? rawImageId.slice(0, 8) : "";
    const fileName = cleanExportField(item.fileName ?? item.file_name ?? shortId);

    return {
      "Company Name": companyName,
      Email: email,
      Phone: phone,
      Website: website,
      "Source Type": sourceType,
      Reviewed: isReviewed ? "Yes" : "No",
      "File Name": fileName,
      "Image ID": imageId,
    };
  });
}

/**
 * Builds the formula-safe RFC-4180 CSV string representation.
 */
export function generateCSVContent(
  items: (CardItem | ExtractedCardData | any)[],
  options: ExportOptions = {}
): string {
  const data = prepareExportData(items, options);
  if (data.length === 0) {
    throw new Error("No eligible rows to export.");
  }

  const headers = Object.keys(data[0]) as (keyof ExportedCardRecord)[];
  const csvRows: string[] = [];

  csvRows.push(headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(","));

  for (const row of data) {
    const values = headers.map((header) => {
      const cleaned = cleanExportField(row[header]);
      if (!cleaned) return "";
      const safe = neutralizeFormulaCell(cleaned, "csv");
      return `"${safe.replace(/"/g, '""')}"`;
    });
    csvRows.push(values.join(","));
  }

  return csvRows.join("\r\n");
}

/**
 * Exports data to CSV file with UTF-8 BOM for Microsoft Excel compatibility.
 */
export function exportToCSV(
  items: (CardItem | ExtractedCardData | any)[],
  options: ExportOptions = {}
): { count: number; filename: string; content: string } {
  const content = generateCSVContent(items, options);
  const data = prepareExportData(items, options);

  const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8;" });
  const filename = `cardvault-leads_${new Date().toISOString().slice(0, 10)}.csv`;

  if (typeof window !== "undefined") {
    triggerDownload(blob, filename);
  }

  return { count: data.length, filename, content };
}

/**
 * Exports data to native .xlsx Excel workbook using zero-CVE write-excel-file.
 */
export async function exportToExcel(
  items: (CardItem | ExtractedCardData | any)[],
  options: ExportOptions = {}
): Promise<{ count: number; filename: string }> {
  const data = prepareExportData(items, options);
  if (data.length === 0) {
    throw new Error("No eligible rows to export.");
  }

  const headers: (keyof ExportedCardRecord)[] = [
    "Company Name",
    "Email",
    "Phone",
    "Website",
    "Source Type",
    "Reviewed",
    "File Name",
    "Image ID",
  ];
  const colWidths = [30, 28, 22, 28, 14, 12, 26, 38];

  const headerRow = headers.map((h) => ({ value: h, fontWeight: "bold" as const }));
  const bodyRows = data.map((row) =>
    headers.map((header) => {
      const cleaned = cleanExportField(row[header]);
      return {
        type: String,
        value: cleaned ? neutralizeFormulaCell(cleaned, "xlsx") : "",
      };
    })
  );

  const filename = `cardvault-leads_${new Date().toISOString().slice(0, 10)}.xlsx`;
  if (typeof window !== "undefined") {
    await writeXlsxFile([headerRow, ...bodyRows], {
      columns: colWidths.map((width) => ({ width })),
      sheet: "Extracted Cards",
    }).toFile(filename);
  }

  return { count: data.length, filename };
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
