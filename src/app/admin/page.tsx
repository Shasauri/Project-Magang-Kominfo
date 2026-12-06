"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DayPicker } from "react-day-picker";
import { ReportHints } from "@/components/report-hints";
import "react-day-picker/dist/style.css";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Download, Pencil } from "lucide-react";
import { isSafeExternalUrl } from "@/app/lib/security";
import { isSocialMediaLinkQuestion, parseSocialMediaAnswer } from "@/app/lib/social-media";

const getCookie = (name: string) => name === "token" ? "session" : null;

type PrintAnswer = {
  id?: number | string;
  answer_type?: string;
  answer_value?: string | null;
  question?: { question_text?: string };
};

const getStoredToken = () => "session";

const getAdminNoteIndicator = (report: {
  status?: string;
  admin_notes?: string | null;
  is_revised?: boolean;
  revision_completed?: boolean;
}): "revised" | "needs-revision" | null => {
  if (report.status === "disetujui" || !report.admin_notes?.trim()) return null;
  return report.is_revised === true || report.revision_completed === true
    ? "revised"
    : "needs-revision";
};

type AdvancedFilters = {
  date_from: string;
  date_to: string;
  score_min: string;
  score_max: string;
  sort_by: string;
  sort_dir: string;
};

const DEFAULT_ADVANCED: AdvancedFilters = {
  date_from: "",
  date_to: "",
  score_min: "",
  score_max: "",
  sort_by: "created_at",
  sort_dir: "desc",
};

const buildReportParams = (
  search: string,
  status: string,
  mediaTypeId: string,
  adv: AdvancedFilters
) => {
  const params: Record<string, string> = {
    sort_by: adv.sort_by,
    sort_dir: adv.sort_dir,
    per_page: "100",
  };
  if (search.trim()) params.search = search.trim();
  if (status) params.status = status;
  if (mediaTypeId) params.media_type_id = mediaTypeId;
  if (adv.date_from) params.date_from = adv.date_from;
  if (adv.date_to) params.date_to = adv.date_to;
  if (adv.score_min) params.score_min = adv.score_min;
  if (adv.score_max) params.score_max = adv.score_max;
  return params;
};

const normalizeAdvanced = (filters: AdvancedFilters): AdvancedFilters => {
  const next = { ...filters };
  if (next.date_from && next.date_to && next.date_from > next.date_to) {
    [next.date_from, next.date_to] = [next.date_to, next.date_from];
  }
  if (next.score_min && (!Number.isFinite(Number(next.score_min)) || Number(next.score_min) < 0)) {
    next.score_min = "";
  }
  if (next.score_max && (!Number.isFinite(Number(next.score_max)) || Number(next.score_max) < 0)) {
    next.score_max = "";
  }
  if (next.score_min && next.score_max && Number(next.score_min) > Number(next.score_max)) {
    [next.score_min, next.score_max] = [next.score_max, next.score_min];
  }
  return next;
};

const fetchAllReports = async (
  baseUrl: string,
  headers: HeadersInit,
  params: Record<string, string>,
  signal: AbortSignal
) => {
  const allReports: Record<string, unknown>[] = [];
  let page = 1;

  while (true) {
    const query = new URLSearchParams({ ...params, page: String(page) });
    const response = await fetch(`${baseUrl}/admin/reports?${query}`, { headers, signal });
    // Abort during body read is swallowed by .catch below, so check explicitly.
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const responseData = await response.json().catch(() => null);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    if (!response.ok) {
      const error = new Error(
        responseData?.message || `Gagal memuat laporan (HTTP ${response.status}).`
      ) as Error & { status?: number; responseData?: unknown };
      error.status = response.status;
      error.responseData = responseData;
      throw error;
    }

    if (Array.isArray(responseData)) {
      return [...allReports, ...responseData];
    }

    const pageReports = responseData?.data || [];
    allReports.push(...pageReports);

    if (
      pageReports.length === 0 ||
      (responseData?.last_page && page >= responseData.last_page)
    ) {
      return allReports;
    }

    page += 1;
  }
};

export default function DashboardPage() {
  const router = useRouter();
  const [userName, setUserName] = useState("Admin");
  const [dashboardData, setDashboardData] = useState({ 
    total_users: 0, 
    total_reports: 0,
    approved_reports: 0,
    pending_reports: 0
  });
  const [reports, setReports] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [reportsError, setReportsError] = useState("");

  const reportHints = useMemo(
    () =>
      reports.flatMap((item) => {
        const kind = getAdminNoteIndicator(item);
        return kind ? [{ reportId: String(item.id), kind }] : [];
      }),
    [reports]
  );

  const hintIds = useMemo(
    () => new Set(reportHints.map((hint) => hint.reportId)),
    [reportHints]
  );
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(new Date());
  
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // ---------- STATE FILTER LAPORAN ----------
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [mediaTypeFilter, setMediaTypeFilter] = useState("");
  const [advancedFilters, setAdvancedFilters] =
    useState<AdvancedFilters>(DEFAULT_ADVANCED);
  const [draftFilters, setDraftFilters] =
    useState<AdvancedFilters>(DEFAULT_ADVANCED);
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  // ---------- STATE UNTUK MODAL CETAK & UBAH STATUS ----------
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [selectedReportId, setSelectedReportId] = useState<number | null>(null);
  const [printReportData, setPrintReportData] = useState<any>(null);
  const [printEditStatus, setPrintEditStatus] = useState("");
  const [isLoadingPrintData, setIsLoadingPrintData] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isStatusUpdating, setIsStatusUpdating] = useState(false);
  
  // State untuk mengontrol status loading saat mengunduh PDF individual
  const [downloadingFileId, setDownloadingFileId] = useState<number | null>(null);

  // ---------- STATE UNTUK MODAL CETAK REKAP LAPORAN ----------
  const [isRecapModalOpen, setIsRecapModalOpen] = useState(false);
  const [mediaTypes, setMediaTypes] = useState<any[]>([]);
  const [selectedMediaTypeId, setSelectedMediaTypeId] = useState<string>("");
  const [isExportingExcel, setIsExportingExcel] = useState(false);

  const handleSessionExpired = useCallback(() => {
    setIsPrintModalOpen(false);
    setSelectedReportId(null);
    setPrintReportData(null);
    setIsRecapModalOpen(false);
    alert("Sesi login sudah habis. Silakan login kembali.");
    router.replace("/login");
  }, [router]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm), 500);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    const fetchData = async () => {
      const token = getStoredToken();
      if (!token) return;

      const headers = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      };

      try {
        const [userRes, dashRes, mediaRes] = await Promise.all([
          fetch(`/api/backend/auth/me`, { headers }),
          fetch(`/api/backend/admin/dashboard`, { headers }),
          fetch(`/api/backend/media-types`, { headers }),
        ]);

        if (userRes.ok) {
          const userData = await userRes.json();
          setUserName(userData.name || "Nabila");
        }
        if (dashRes.ok) {
          setDashboardData(await dashRes.json());
        }
        if (mediaRes.ok) {
          const mediaData = await mediaRes.json();
          setMediaTypes(mediaData || []);
        }
      } catch (error) {
        console.error("Gagal mengambil data API", error);
      }
    };

    fetchData();
  }, [refreshTrigger]);

  useEffect(() => {
    const controller = new AbortController();

    const fetchReports = async () => {
      setIsLoading(true);
      setReportsError("");

      const token = getStoredToken();
      if (!token) {
        setReportsError("Sesi login tidak ditemukan. Silakan login kembali.");
        setIsLoading(false);
        return;
      }

      const headers = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      };

      try {
        const reportsData = await fetchAllReports(
          "/api/backend",
          headers,
          buildReportParams(
            debouncedSearch,
            statusFilter,
            mediaTypeFilter,
            advancedFilters
          ),
          controller.signal
        );
        setReports(reportsData);
      } catch (error) {
        if (controller.signal.aborted) return;
        const reportError = error as Error & {
          status?: number;
          responseData?: unknown;
        };
        if (reportError.status === 401) {
          handleSessionExpired();
          return;
        }
        setReportsError(reportError.message);
        console.error(
          "Gagal mengambil laporan admin:",
          reportError.status,
          reportError.responseData
        );
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };

    fetchReports();
    return () => controller.abort();
  }, [
    refreshTrigger,
    debouncedSearch,
    statusFilter,
    mediaTypeFilter,
    advancedFilters,
    handleSessionExpired,
  ]);

  const openPrintModal = async (reportId: number) => {
    setIsPrintModalOpen(true);
    setSelectedReportId(reportId);
    setIsLoadingPrintData(true);
    setPrintReportData(null);

    const token = getCookie("token");
    try {
      const res = await fetch(`/api/backend/admin/reports/${reportId}`, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setPrintReportData(data.report);
        setPrintEditStatus(data.report.status);
      }
    } catch (error) {
      console.error("Gagal memuat detail laporan", error);
    } finally {
      setIsLoadingPrintData(false);
    }
  };

  const closePrintModal = () => {
    setIsPrintModalOpen(false);
    setSelectedReportId(null);
    setPrintReportData(null);
  };

  const handleAutoUpdateStatus = async (newStatus: string) => {
    if (!selectedReportId) return;
    
    setPrintEditStatus(newStatus); 
    setIsStatusUpdating(true); 
    
    const token = getCookie("token");
    try {
      const res = await fetch(`/api/backend/admin/reports/${selectedReportId}/status`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ status: newStatus })
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (res.ok) {
        setRefreshTrigger(prev => prev + 1);
      } else {
        alert("Gagal memperbarui status secara otomatis.");
      }
    } catch (error) {
      console.error("Error auto-update status:", error);
      alert("Terjadi kesalahan jaringan saat menyimpan status.");
    } finally {
      setIsStatusUpdating(false);
    }
  };

  const handlePrintOnly = async () => {
    if (!selectedReportId || !printReportData) return;
    setIsPrinting(true);
    const token = getCookie("token");
    const baseURL = "/api/backend";

    try {
      const pdfRes = await fetch(`${baseURL}/admin/reports/${selectedReportId}/pdf`, {
        headers: { "Authorization": `Bearer ${token}` }
      });

      if (pdfRes.status === 401) {
        handleSessionExpired();
        return;
      }
      if (pdfRes.ok) {
        const blob = await pdfRes.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Laporan_${printReportData.report_code || 'Media'}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        
        closePrintModal();
      } else {
        alert("Terjadi kesalahan saat membuat file PDF.");
      }
    } catch (error) {
      console.error("Error cetak:", error);
      alert("Gagal memproses pengunduhan PDF.");
    } finally {
      setIsPrinting(false);
    }
  };

  // ---------- FUNGSI UNDUH PDF LAMPIRAN (DENGAN TOKEN) ----------
  const handleDownloadPdf = async (questionId: number) => {
    if (!selectedReportId) return;
    
    setDownloadingFileId(questionId);
    const token = getCookie("token");

    try {
      const res = await fetch(`/api/backend/reports/${selectedReportId}/attachments/${questionId}/download`, {
        method: "GET",
        headers: { "Authorization": `Bearer ${token}` }
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `Dokumen_Bukti_${printReportData?.report_code || 'Media'}_Q${questionId}.pdf`; 
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      } else {
        const err = await res.json().catch(() => ({ message: "Gagal mengunduh dokumen." }));
        alert(err.message || "Gagal mengunduh dokumen.");
      }
    } catch (error) {
      console.error(error);
      alert("Terjadi kesalahan jaringan saat mengunduh dokumen.");
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleExportExcel = async () => {
    setIsExportingExcel(true);
    const token = getCookie("token");
    const baseURL = "/api/backend";

    let url = `${baseURL}/admin/export-excel`;
    if (selectedMediaTypeId) {
      url += `?media_type_id=${selectedMediaTypeId}`;
    }

    try {
      const res = await fetch(url, {
        headers: { "Authorization": `Bearer ${token}` }
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (res.ok) {
        const blob = await res.blob();
        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        
        // Cari nama kategori media untuk nama file jika ada
        const selectedMedia = mediaTypes.find(t => String(t.id) === String(selectedMediaTypeId));
        const categoryLabel = selectedMedia ? selectedMedia.name.replace(/\s+/g, '_') : 'Semua';
        
        a.download = `Rekap_Laporan_Media_${categoryLabel}.xlsx`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(downloadUrl);
        
        setIsRecapModalOpen(false);
      } else {
        const errData = await res.json().catch(() => null);
        alert(errData?.message || "Terjadi kesalahan saat mengunduh rekap Excel.");
      }
    } catch (error) {
      console.error("Error export excel:", error);
      alert("Gagal memproses pengunduhan Excel.");
    } finally {
      setIsExportingExcel(false);
    }
  };

  const openFilterDialog = () => {
    setDraftFilters(advancedFilters);
    setIsFilterOpen(true);
  };

  const applyFilters = () => {
    setAdvancedFilters(normalizeAdvanced(draftFilters));
    setIsFilterOpen(false);
  };

  const resetFilters = () => {
    // Set debouncedSearch directly so the old search does not linger 500ms.
    setSearchTerm("");
    setDebouncedSearch("");
    setStatusFilter("");
    setMediaTypeFilter("");
    setAdvancedFilters(DEFAULT_ADVANCED);
    setDraftFilters(DEFAULT_ADVANCED);
    setIsFilterOpen(false);
  };

  const advancedFilterCount =
    [
      advancedFilters.date_from,
      advancedFilters.date_to,
      advancedFilters.score_min,
      advancedFilters.score_max,
    ].filter(Boolean).length +
    (advancedFilters.sort_by !== DEFAULT_ADVANCED.sort_by ||
    advancedFilters.sort_dir !== DEFAULT_ADVANCED.sort_dir
      ? 1
      : 0);
  const hasActiveFilters = Boolean(
    debouncedSearch || statusFilter || mediaTypeFilter || advancedFilterCount
  );

  let modalMediaName = "-";
  let modalFiles: any[] = [];
  let modalLinks: any[] = [];

  if (printReportData && printReportData.answers) {
    const mediaNameAns = printReportData.answers.find((a: any) => 
      a.question?.question_text?.toLowerCase().includes("nama media")
    );
    if (mediaNameAns) modalMediaName = mediaNameAns.answer_value;

    modalFiles = printReportData.answers.filter((a: any) => a.answer_type === 'file' && a.answer_value);

    const urlAnswers = printReportData.answers.filter((a: PrintAnswer) =>
      a.answer_type === 'url' && a.answer_value && !isSocialMediaLinkQuestion(a.question)
    );
    const socialAnswer = printReportData.answers.find((a: PrintAnswer) =>
      isSocialMediaLinkQuestion(a.question) &&
      typeof a.answer_value === "string" &&
      !a.answer_value.trim().toLowerCase().startsWith("tidak")
    );
    const socialLinks = parseSocialMediaAnswer(socialAnswer?.answer_value)
      .filter((link) => isSafeExternalUrl(link.url))
      .map((link, index) => ({
        id: `social-${socialAnswer?.id ?? "answer"}-${index}`,
        answer_value: link.url,
      }));

    modalLinks = [...urlAnswers, ...socialLinks];
  }

  return (
    <div className="flex w-full h-full relative">
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 pb-8 sm:pb-10 pt-2">
        <h2 data-tour="admin-greeting" className="text-xl font-bold text-slate-800 mb-6">Selamat Datang, {userName}!</h2>

        {/* Card Widgets */}
        <div data-tour="admin-summary" className="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-10">
          <Card className="flex flex-row items-center gap-5 rounded-2xl border border-slate-100 p-6">
            <div className="w-14 h-14 rounded-full bg-blue-50 flex items-center justify-center text-blue-500 flex-shrink-0">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-7 h-7"><path d="M4.5 6.375a4.125 4.125 0 1 1 8.25 0 4.125 4.125 0 0 1-8.25 0ZM14.25 8.625a3.375 3.375 0 1 1 6.75 0 3.375 3.375 0 0 1-6.75 0ZM1.5 19.125a7.125 7.125 0 0 1 14.25 0v.003l-.001.119a.75.75 0 0 1-.363.63 13.067 13.067 0 0 1-6.761 1.873c-2.472 0-4.786-.684-6.76-1.873a.75.75 0 0 1-.364-.63l-.001-.122ZM17.25 19.128l-.001.144a2.25 2.25 0 0 1-.233.96 10.088 10.088 0 0 0 5.06-1.01.75.75 0 0 0 .42-.643 4.875 4.875 0 0 0-6.957-4.611 8.586 8.586 0 0 1 1.71 5.157v.003Z" /></svg>
            </div>
            <div>
              <p className="text-xs text-slate-500 font-medium">Data Pelapor</p>
              <h3 className="text-2xl font-bold text-slate-800">{dashboardData.total_users}</h3>
              <p className="text-[10px] text-slate-400 mt-1">Data User Pelapor</p>
            </div>
          </Card>

          <Card className="flex flex-row items-center gap-5 rounded-2xl border border-slate-100 p-6">
            <div className="w-14 h-14 rounded-full bg-orange-50 flex items-center justify-center text-orange-400 flex-shrink-0">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-7 h-7"><path fillRule="evenodd" d="M7.5 5.25a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v.205c.933.085 1.857.197 2.774.334 1.454.218 2.476 1.483 2.476 2.917v3.033c0 1.211-.734 2.352-1.936 2.752A24.726 24.726 0 0 1 12 15.75c-2.73 0-5.36-.442-7.814-1.259-1.202-.4-1.936-1.541-1.936-2.752V8.706c0-1.434 1.022-2.7 2.476-2.917A48.814 48.814 0 0 1 7.5 5.455V5.25Zm7.5 0v.25a49.112 49.112 0 0 0-6 0v-.25a1.5 1.5 0 0 1 1.5-1.5h3a1.5 1.5 0 0 1 1.5 1.5Zm-3 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z" clipRule="evenodd" /><path d="M3 18.4v-2.796a4.3 4.3 0 0 0 .713.31A26.226 26.226 0 0 0 12 17.25c2.892 0 5.68-.468 8.287-1.335.252-.084.49-.189.713-.311V18.4c0 1.452-1.047 2.728-2.523 2.923-2.12.282-4.282.427-6.477.427-2.195 0-4.356-.145-6.477-.427C4.047 21.128 3 19.852 3 18.4Z" /></svg>
            </div>
            <div>
              <p className="text-xs text-slate-500 font-medium">Data Proposal Media</p>
              <h3 className="text-2xl font-bold text-slate-800">{dashboardData.total_reports}</h3>
              <p className="text-[10px] text-slate-400 mt-1">Seluruh Data Proposal Media</p>
            </div>
          </Card>
        </div>

        {/* Tabel Laporan */}
        <div data-tour="admin-reports-table" className="bg-white rounded-2xl shadow-sm border border-slate-100 p-4 sm:p-6 lg:p-8">
          <div className="mb-6 flex flex-col gap-4">
            <div>
              <h3 className="text-lg font-bold text-slate-800">Daftar proposal media</h3>
              <p className="text-xs text-slate-400 mt-1">Memantau list proposal media dari pelapor</p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
              <div className="relative w-full sm:w-56">
                <div className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none text-slate-400">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" /></svg>
                </div>
                <Input
                  type="text"
                  aria-label="Cari laporan"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Cari nama/email/kode laporan..."
                  className="h-10 rounded-xl bg-slate-50/50 py-2 pl-11 pr-4 text-sm"
                />
              </div>

              <div className="relative w-full sm:w-40 sm:shrink-0">
                <select
                  aria-label="Filter status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="block h-10 w-full appearance-none rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">Semua Status</option>
                  <option value="pending">Pending</option>
                  <option value="proses">Di Proses</option>
                  <option value="disetujui">Di Verifikasi</option>
                </select>
                <div className="absolute inset-y-0 right-0 flex items-center pr-4 pointer-events-none text-slate-400">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
                </div>
              </div>

              <div className="relative w-full sm:w-40 sm:shrink-0">
                <select
                  aria-label="Filter tipe media"
                  value={mediaTypeFilter}
                  onChange={(e) => setMediaTypeFilter(e.target.value)}
                  className="block h-10 w-full appearance-none rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">Semua Tipe Media</option>
                  {mediaTypes.map((type) => (
                    <option key={type.id} value={type.id}>{type.name}</option>
                  ))}
                </select>
                <div className="absolute inset-y-0 right-0 flex items-center pr-4 pointer-events-none text-slate-400">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
                </div>
              </div>

              <Button
                type="button"
                variant="outline"
                onClick={openFilterDialog}
                className="h-10 rounded-xl px-4 text-xs font-semibold"
              >
                Filter{advancedFilterCount ? ` (${advancedFilterCount})` : ""}
              </Button>

              <button
                data-tour="admin-recap-button"
                onClick={() => setIsRecapModalOpen(true)}
                className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#009b77] hover:bg-[#008263] text-white font-bold text-xs shadow-md shadow-[#009b77]/25 transition-all cursor-pointer shrink-0"
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" /></svg>
                Cetak Rekap Proposal
              </button>
            </div>
          </div>

          <div className="min-w-0 overflow-x-auto">
            <table className="min-w-[760px] w-full table-fixed text-sm text-left">
              <colgroup>
                <col className="w-[12%]" />
                <col className="w-[18%]" />
                <col className="w-[14%]" />
                <col className="w-[12%]" />
                <col className="w-[15%]" />
                <col className="w-[9%]" />
                <col className="w-[12%]" />
                <col className="w-[8%]" />
              </colgroup>
              <thead>
                <tr className="text-xs font-semibold text-slate-500 border-b border-slate-100">
                  <th className="pb-4 font-medium">Kode Media</th>
                  <th className="pb-4 font-medium">Nama Media</th>
                  <th className="pb-4 font-medium">Tanggal submit</th>
                  <th className="pb-4 font-medium">Tipe media</th>
                  <th className="pb-4 font-medium text-center">Kategori</th>
                  <th className="pb-4 font-medium text-center">Penilaian</th>
                  <th className="pb-4 font-medium text-center">Status</th>
                  <th className="pb-4 font-medium text-center">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {isLoading ? (
                  <tr><td colSpan={8} className="py-8 text-center text-slate-400">Memuat data...</td></tr>
                ) : reports.length === 0 ? (
                  <tr><td colSpan={8} className="py-8 text-center text-slate-400">{reportsError || (hasActiveFilters ? "Tidak ada laporan yang cocok dengan filter." : "Belum ada laporan.")}</td></tr>
                ) : (
                  reports.map((item, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 transition-colors">
                      <td className="break-words py-4 font-medium text-slate-700">{item.report_code}</td>
                      <td className="break-words py-4 text-slate-600">
                        <span className="inline-flex items-center gap-2">
                          {item.media_name}
                          {hintIds.has(String(item.id)) && (
                            <span className="inline-block size-2" aria-hidden="true" data-report-hint={item.id} />
                          )}
                        </span>
                      </td>
                      <td className="break-words py-4 text-slate-500">{item.submitted_at ? item.submitted_at.substring(0, 10) : '-'}</td>
                      <td className="break-words py-4 text-slate-600">{item.media_type}</td>
                      <td className="break-words py-4 text-center text-slate-600">{item.category}</td>
                      <td className="break-words py-4 text-center font-semibold text-slate-700">{item.total_score}</td>
                      
                      <td className="py-4 text-center">
                        <Badge variant="outline" className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                          item.status === 'disetujui' ? 'border-green-200 bg-green-100 text-green-700' : 
                          item.status === 'proses' ? 'border-orange-200 bg-orange-100 text-orange-700' :
                          'border-red-200 bg-red-100 text-red-700'
                        }`}>
                          {item.status === 'disetujui' ? 'Di Verifikasi' : 
                           item.status === 'proses' ? 'Di Proses' : 
                           'Pending'}
                        </Badge>
                      </td>
                      
                      <td className="py-4 text-center">
                        <div className="flex items-center justify-center gap-3">
                          <Link href={`/admin/reports/${item.id}`} className="text-slate-400 hover:text-blue-600 transition-colors" title="Lihat Detail">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" /></svg>
                          </Link>
                          
                          <button onClick={() => openPrintModal(item.id)} className="text-slate-400 hover:text-slate-600 transition-colors" title="Cetak & Ubah Status">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" /></svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {!isPrintModalOpen && !isRecapModalOpen && (
          <ReportHints items={reportHints} />
        )}
      </main>

      {/* SIDEBAR KANAN (Kalender & Status) */}
      <aside data-tour="admin-status-sidebar" className="hidden xl:block w-[400px] shrink-0 bg-slate-50 border-l border-slate-200 p-8 sticky top-0 h-[calc(100vh-88px)]">
        <Card className="mb-6 rounded-2xl border border-slate-100 p-6">
          <div className="flex items-center justify-between mb-2">
            <h4 className="font-semibold text-sm text-blue-600">Kalender</h4>
          </div>
          <style>{`
            .rdp { --rdp-cell-size: 34px; margin: 0 auto; }
            .rdp-caption_label { font-size: 0.875rem; font-weight: 700; color: #1e293b; }
            .rdp-nav { display: flex; gap: 0.5rem; }
            .rdp-nav_button { width: 1.75rem; height: 1.75rem; border-radius: 0.5rem; display: flex; align-items: center; justify-content: center; background-color: transparent; }
            .rdp-button:focus, .rdp-button:active, .rdp-nav_button:focus { outline: none !important; box-shadow: none !important; border: none !important; background-color: transparent; }
            .rdp-nav_button:hover { background-color: #f1f5f9 !important; }
            .rdp-head_cell { font-size: 0.7rem; font-weight: 600; color: #94a3b8; padding-bottom: 0.5rem; }
            .rdp-day { font-size: 0.75rem; font-weight: 500; color: #475569; border-radius: 50% !important; cursor: pointer; }
            .rdp-day_today:not(.rdp-day_selected) { color: #2563eb; font-weight: 800; background-color: #eff6ff; }
            .rdp-day_selected, .rdp-day_selected:focus-visible, .rdp-day_selected:hover { background-color: #2563eb !important; color: white !important; font-weight: 700; }
            .rdp-day:hover:not([disabled]):not(.rdp-day_selected) { background-color: #f1f5f9; }
          `}</style>
          <div className="flex justify-center text-sm">
            <DayPicker mode="single" selected={selectedDate} onSelect={setSelectedDate} showOutsideDays className="text-slate-700 w-full" />
          </div>
        </Card>

        <Card className="rounded-2xl border border-slate-100 p-6">
          <div className="mb-4">
            <h4 className="font-semibold text-sm text-slate-800">Status proposal</h4>
            <p className="text-[10px] text-slate-400">Rekap Status proposal</p>
          </div>
          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 bg-blue-50/50 rounded-xl border border-blue-100">
              <div className="flex items-center gap-3">
                <div className="w-6 h-6 rounded-full bg-blue-100 flex items-center justify-center text-blue-600">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4"><path fillRule="evenodd" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z" clipRule="evenodd" /></svg>
                </div>
                <span className="text-xs font-medium text-blue-800">Proposal diverifikasi</span>
              </div>
              <span className="text-xs font-bold bg-blue-600 text-white px-3 py-1 rounded-full">{dashboardData.approved_reports || 0}</span>
            </div>
            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-6 h-6 rounded-full bg-slate-200 flex items-center justify-center text-slate-600">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4"><path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" /></svg>
                </div>
                <span className="text-xs font-medium text-slate-600">Proposal belum diverifikasi</span>
              </div>
              <span className="text-xs font-bold bg-slate-200 text-slate-600 px-3 py-1 rounded-full">{dashboardData.pending_reports || 0}</span>
            </div>
          </div>
        </Card>
      </aside>

      {/* ================= MODAL CETAK & UBAH STATUS (AUTO-SAVE) ================= */}
      {isPrintModalOpen && (
        <Dialog open={isPrintModalOpen} onOpenChange={(open) => !open && closePrintModal()}>
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-hidden rounded-2xl bg-white p-0 shadow-xl sm:max-h-[calc(100dvh-4rem)] sm:max-w-7xl">
            
            {/* Header Modal */}
            <div className="flex flex-col gap-4 border-b border-slate-100 p-4 pb-5 sm:flex-row sm:items-center sm:justify-between sm:p-8 sm:pb-6">
              <div className="flex items-center gap-4">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Pencil className="size-5" />
                </div>
                <div>
                  <DialogHeader>
                    <DialogTitle className="text-base font-semibold text-slate-900">Cetak Hasil Laporan</DialogTitle>
                    <DialogDescription className="text-xs text-slate-400">Lakukan Cetak Hasil Laporan</DialogDescription>
                  </DialogHeader>
                </div>
              </div>
            </div>

            {/* Indikator Loading Auto-Save */}
            {isStatusUpdating && (
              <div className="absolute top-[88px] left-0 right-0 z-10 flex justify-center">
                <div className="bg-slate-800 text-white text-xs font-medium px-4 py-1.5 rounded-b-lg shadow-md animate-pulse">
                  Menyimpan status baru...
                </div>
              </div>
            )}

            {/* Body Modal */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:space-y-6 sm:p-8">
              {isLoadingPrintData ? (
                <div className="text-center py-10 text-slate-400 font-medium animate-pulse">Menyiapkan data laporan...</div>
              ) : (
                <>
                  {/* Row 1: Nama Media */}
                  <div className="flex flex-col gap-2">
                    <Label className="text-xs font-medium text-slate-700">Nama Media <span className="text-red-500">*</span></Label>
                    <Input type="text" disabled value={modalMediaName} className="h-8 rounded-md border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700" />
                  </div>

                  {/* Row 2: Grid File Bukti & Link */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                    
                    {/* MODIFIKASI: BAGIAN FILE BUKTI SEKARANG MENGGUNAKAN FUNGSI UNDUH PDF */}
                    <div className="flex flex-col gap-2">
                      <Label className="text-xs font-medium text-slate-700">File Bukti <span className="text-red-500">*</span></Label>
                      <div className="grid grid-cols-2 gap-3">
                        {modalFiles.length > 0 ? modalFiles.map((file, i) => {
                          const qId = file.question_id || file.question?.id;
                          const isDownloading = downloadingFileId === qId;
                          
                          return (
                            <Button
                              type="button"
                              variant="outline"
                              size="default"
                              key={file.id}
                              onClick={() => handleDownloadPdf(qId)}
                              disabled={isDownloading}
                              title={file.question?.question_text}
                              className="h-10 justify-between rounded-md border-slate-200 bg-slate-50 px-3 text-left text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50"
                            >
                              <span className="truncate pr-2">
                                {isDownloading ? "Mengunduh..." : `File Bukti ${file.question?.question_text || i + 1}`}
                              </span>
                              <Download className={isDownloading ? "animate-bounce text-blue-600" : "text-slate-400"} />
                            </Button>
                          );
                        }) : (
                          <div className="col-span-2 text-xs text-slate-400 py-3 italic">Tidak ada file terlampir.</div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Label className="text-xs font-medium text-slate-700">Link <span className="text-red-500">*</span></Label>
                      <div className="grid grid-cols-2 gap-3">
                        {modalLinks.length > 0 ? modalLinks.map((link) => (
                          <div key={link.id} className="h-10 min-w-0 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
                            {isSafeExternalUrl(link.answer_value) ? (
                              <a href={link.answer_value} target="_blank" rel="noopener noreferrer" title={link.answer_value} className="block w-full truncate text-xs font-medium text-slate-700 hover:text-blue-600 hover:underline">
                                {link.question?.question_text || link.answer_value}
                              </a>
                            ) : (
                              <span className="block w-full truncate text-xs font-medium text-slate-500">
                                Tautan tidak valid
                              </span>
                            )}
                          </div>
                        )) : (
                          <div className="col-span-2 text-xs text-slate-400 py-3 italic">Tidak ada link terlampir.</div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Row 3: Total Skor, Kategori, Status */}
                  <div className="grid grid-cols-1 gap-6 border-t border-slate-100 pt-5 md:grid-cols-3">
                    <div>
                      <Label className="mb-2 text-[10px] font-medium uppercase text-slate-700">TOTAL SKOR <span className="text-red-500">*</span></Label>
                      <Input type="text" disabled value={printReportData?.total_score ? parseFloat(printReportData.total_score).toFixed(2) : "0.00"} className="h-10 rounded-lg border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700" />
                    </div>
                    <div>
                      <Label className="mb-2 text-[10px] font-medium uppercase text-slate-700">KATEGORI <span className="text-red-500">*</span></Label>
                      <Input type="text" disabled value={printReportData?.category || "-"} className="h-10 rounded-lg border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700" />
                    </div>
                    <div>
                      <Label className="mb-2 text-[10px] font-medium uppercase text-slate-700">STATUS LAPORAN <span className="text-red-500">*</span></Label>
                      <Select
                        value={printEditStatus}
                        onValueChange={(value) => value && handleAutoUpdateStatus(value)}
                        disabled={isStatusUpdating}
                      >
                        <SelectTrigger className="relative h-10 w-full rounded-lg border-slate-200 bg-white pl-8 text-xs font-semibold text-slate-800">
                          <span className={`absolute left-3 size-1.5 rounded-full ${
                            printEditStatus === "disetujui" ? "bg-green-500" : printEditStatus === "pending" ? "bg-blue-500" : "bg-orange-500"
                          }`} />
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="disetujui">Di Verifikasi</SelectItem>
                          <SelectItem value="pending">Pending</SelectItem>
                          <SelectItem value="proses">Diproses</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Footer Modal */}
            <div className="flex flex-col-reverse gap-3 border-t border-slate-100 bg-white p-4 sm:flex-row sm:justify-end sm:p-6">
              <Button
                type="button"
                variant="outline"
                onClick={closePrintModal} 
                disabled={isPrinting || isLoadingPrintData}
                className="h-10 w-full rounded-md border-slate-200 px-6 text-xs font-semibold text-slate-700 sm:w-auto"
              >
                Batal
              </Button>
              
              <Button
                type="button"
                onClick={handlePrintOnly}
                disabled={isPrinting || isLoadingPrintData || isStatusUpdating}
                className="h-10 w-full rounded-md bg-blue-600 px-6 text-xs font-semibold text-white hover:bg-blue-700 sm:w-auto"
              >
                {isPrinting ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                    Memproses...
                  </>
                ) : (
                  "Cetak Laporan"
                )}
              </Button>
            </div>
            
          </DialogContent>
        </Dialog>
      )}
      {/* ================= MODAL CETAK REKAP LAPORAN ================= */}
      {isRecapModalOpen && (
        <Dialog open={isRecapModalOpen} onOpenChange={(open) => !open && setIsRecapModalOpen(false)}>
          <DialogContent className="max-w-md rounded-3xl p-4 sm:p-8">
            
            {/* Tombol Close */}
            {/* Header Modal */}
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0 1 10.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0a2.25 2.25 0 0 1-2.25 2.25H8.59a2.25 2.25 0 0 1-2.25-2.25M17.66 18H18.75c.621 0 1.125-.504 1.125-1.125V11.25c0-1.242-1.003-2.25-2.25-2.25H6.375c-1.242 0-2.25 1.008-2.25 2.25v5.625c0 .621.504 1.125 1.125 1.125H6.34m12.31-6.75H5.34m13.31-6.75H5.34m-3.46-3.75h.008v.008H15V8.25Z" />
                </svg>
              </div>
              <div>
                <DialogHeader>
                  <DialogTitle className="text-lg font-bold text-slate-900">Cetak Rekap Proposal</DialogTitle>
                  <DialogDescription className="mt-0.5 text-xs">Lakukan Cetak Hasil Proposal</DialogDescription>
                </DialogHeader>
              </div>
            </div>

            {/* Deskripsi */}
            <div className="mb-6 space-y-1">
              <p className="text-xs text-slate-500 font-medium">
                Mencetak rekap proposal berdasarkan Filter Kategori Media
              </p>
              <p className="text-[11px] text-slate-400 italic">
                *Laporan hasil rekap akan dicetak kedalam bentuk .xlsx
              </p>
            </div>

            {/* Input Dropdown */}
            <div className="mb-8">
              <div className="relative">
                <select
                  value={selectedMediaTypeId}
                  onChange={(e) => setSelectedMediaTypeId(e.target.value)}
                  className="block w-full appearance-none rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-700 font-medium text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none cursor-pointer"
                >
                  <option value="">Filter Kategori Media</option>
                  {mediaTypes.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.name}
                    </option>
                  ))}
                </select>
                <div className="absolute inset-y-0 right-0 flex items-center pr-4 pointer-events-none text-slate-400">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
                </div>
              </div>
            </div>

            {/* Footer Buttons */}
            <div className="flex items-center gap-3 w-full">
              <button 
                onClick={() => setIsRecapModalOpen(false)} 
                disabled={isExportingExcel}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 font-semibold text-sm hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                Kembali
              </button>
              <button 
                onClick={handleExportExcel}
                disabled={isExportingExcel}
                className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isExportingExcel ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                    Memproses...
                  </>
                ) : (
                  "Cetak"
                )}
              </button>
            </div>

          </DialogContent>
        </Dialog>
      )}

      {/* ================= MODAL FILTER LANJUTAN ================= */}
      {isFilterOpen && (
        <Dialog open={isFilterOpen} onOpenChange={(open) => !open && setIsFilterOpen(false)}>
          <DialogContent className="max-w-md rounded-3xl p-4 sm:p-8">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold text-slate-900">Filter Laporan</DialogTitle>
              <DialogDescription className="text-xs">
                Saring laporan berdasarkan tanggal, skor, dan urutan.
              </DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="filter-date-from">Dari tanggal</Label>
                <Input
                  id="filter-date-from"
                  type="date"
                  value={draftFilters.date_from}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, date_from: e.target.value }))}
                  className="h-10 rounded-xl"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="filter-date-to">Sampai tanggal</Label>
                <Input
                  id="filter-date-to"
                  type="date"
                  value={draftFilters.date_to}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, date_to: e.target.value }))}
                  className="h-10 rounded-xl"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="filter-score-min">Skor min</Label>
                <Input
                  id="filter-score-min"
                  type="number"
                  min={0}
                  step={1}
                  value={draftFilters.score_min}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, score_min: e.target.value }))}
                  className="h-10 rounded-xl"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="filter-score-max">Skor max</Label>
                <Input
                  id="filter-score-max"
                  type="number"
                  min={0}
                  step={1}
                  value={draftFilters.score_max}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, score_max: e.target.value }))}
                  className="h-10 rounded-xl"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="filter-sort-by">Urutkan berdasarkan</Label>
                <select
                  id="filter-sort-by"
                  value={draftFilters.sort_by}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, sort_by: e.target.value }))}
                  className="block h-10 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                >
                  <option value="created_at">Tanggal Submit</option>
                  <option value="total_score">Total Skor</option>
                  <option value="status">Status</option>
                  <option value="report_code">Kode Laporan</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="filter-sort-dir">Arah urutan</Label>
                <select
                  id="filter-sort-dir"
                  value={draftFilters.sort_dir}
                  onChange={(e) => setDraftFilters((prev) => ({ ...prev, sort_dir: e.target.value }))}
                  className="block h-10 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                >
                  <option value="desc">Turun</option>
                  <option value="asc">Naik</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-3 w-full">
              <Button
                type="button"
                variant="outline"
                onClick={resetFilters}
                className="flex-1 h-10 rounded-xl text-sm font-semibold"
              >
                Reset
              </Button>
              <Button
                type="button"
                onClick={applyFilters}
                className="flex-1 h-10 rounded-xl text-sm font-semibold"
              >
                Terapkan
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

    </div>
  );
}