import * as XLSX from 'xlsx';

export interface ExamAnswerDoc {
  maDe: string;
  questions: Array<{
    id?: string | number;
    type: string;
    level?: string;
    lesson?: string;
    content: string;
    options?: any;
    answer: any;
    image?: string;
  }>;
}

export interface ExcelHeaderInfo {
  deThiTitle?: string;
  soGiaoDuc?: string;
  truongHoc?: string;
  namHoc?: string;
  monHoc?: string;
  thoiGian?: number | string;
}

/**
 * Format answer text cleanly based on question type
 */
export function formatAnswerDisplay(type: string, rawAnswer: any, options?: any): string {
  if (rawAnswer === undefined || rawAnswer === null) return '';

  let ans = rawAnswer;
  if (typeof ans === 'string' && (ans.startsWith('{') || ans.startsWith('['))) {
    try {
      ans = JSON.parse(ans);
    } catch (e) {}
  }

  const normType = String(type || '').trim().toLowerCase();

  // 1. Trắc nghiệm 4-1
  if (normType === '4-1' || normType === 'trac_nghiem' || normType === 'mcq') {
    if (typeof ans === 'string') {
      return ans.trim().toUpperCase();
    }
    if (typeof ans === 'object' && ans !== null) {
      return String(ans.key || ans.answer || ans.value || '').trim().toUpperCase();
    }
    return String(ans).trim().toUpperCase();
  }

  // 2. Đúng - Sai (TF4)
  if (normType === 'tf4' || normType === 'dung_sai' || normType === 'true_false') {
    // Nếu là object dạng { a: true/false, b: ... } hoặc { a: 'Đ'/'S', ... }
    if (typeof ans === 'object' && ans !== null) {
      const getTF = (val: any) => {
        if (val === true || val === 1 || String(val).toLowerCase() === 'true' || String(val).toUpperCase() === 'Đ' || String(val).toUpperCase() === 'D' || String(val).toUpperCase() === 'T') return 'Đ';
        return 'S';
      };
      const a = getTF(ans.a ?? ans.A);
      const b = getTF(ans.b ?? ans.B);
      const c = getTF(ans.c ?? ans.C);
      const d = getTF(ans.d ?? ans.D);
      return `a: ${a} | b: ${b} | c: ${c} | d: ${d}`;
    }

    const ansStr = String(ans).trim();
    // Dạng 'A&C' hoặc 'A,C' hoặc 'AC' (những ý đúng)
    if (ansStr.includes('&') || /^[A-D,\s]+$/i.test(ansStr)) {
      const upper = ansStr.toUpperCase();
      const isA = upper.includes('A');
      const isB = upper.includes('B');
      const isC = upper.includes('C');
      const isD = upper.includes('D');
      return `a: ${isA ? 'Đ' : 'S'} | b: ${isB ? 'Đ' : 'S'} | c: ${isC ? 'Đ' : 'S'} | d: ${isD ? 'Đ' : 'S'}`;
    }

    return ansStr;
  }

  // Excel cells are plain text, not an equation-rendering canvas.
  // Preserve LaTeX and delimiters EXACTLY for subsequent editing/printing.
  // Never strip $...$, \\( ... \\), braces or mhchem markup.
  // Answers can literally be HTML tags (e.g. <br/> in Informatics exams).
  // Excel is text-only: do not interpret or strip source HTML markup.
  return String(ans ?? '').trim();
}

/**
 * Sinh file Excel bảng đáp án theo chuẩn giáo dục Việt Nam:
 * - Sheet 1: BẢNG ĐÁP ÁN TỔNG HỢP (Các cột tương ứng từng Mã đề thi)
 * - Sheet 2: Chi tiết câu hỏi và đáp án từng mã đề
 */
export function generateExamAnswerExcel(
  headerInfo: ExcelHeaderInfo,
  examDocs: ExamAnswerDoc[]
): Uint8Array {
  const wb = XLSX.utils.book_new();

  // -------------------------------------------------------------
  // SHEET 1: BẢNG ĐÁP ÁN TỔNG HỢP THEO MÃ ĐỀ (MATRIX VIEW)
  // -------------------------------------------------------------
  const title = (headerInfo.deThiTitle || 'ĐỀ KIỂM TRA').toUpperCase();
  const soGD = (headerInfo.soGiaoDuc || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO').toUpperCase();
  const truong = (headerInfo.truongHoc || 'TRƯỜNG THPT').toUpperCase();
  const mon = (headerInfo.monHoc || '').toUpperCase();
  const nam = headerInfo.namHoc || 'NĂM HỌC 2026 - 2027';
  const time = headerInfo.thoiGian ? `${headerInfo.thoiGian} phút` : '45 phút';

  const matrixRows: any[][] = [];

  // Tiêu đề & Thông tin chung
  matrixRows.push([soGD, '', 'BẢNG ĐÁP ÁN ĐỀ THI TRẮC NGHIỆM']);
  matrixRows.push([truong, '', title]);
  matrixRows.push([`Môn: ${mon}`, '', `Năm học: ${nam} | Thời gian làm bài: ${time}`]);
  matrixRows.push([]); // Dòng trống

  // Header bảng: STT | Loại câu | Mã đề 1 | Mã đề 2 | ...
  const tableHeader = ['STT', 'Phần / Dạng câu'];
  for (const doc of examDocs) {
    tableHeader.push(`Mã đề ${doc.maDe}`);
  }
  matrixRows.push(tableHeader);

  // Tìm số lượng câu hỏi tối đa giữa các đề
  const maxQuestions = Math.max(...examDocs.map(d => d.questions.length), 0);

  for (let i = 0; i < maxQuestions; i++) {
    const qNum = i + 1;
    // Lấy dạng câu hỏi từ đề đầu tiên có câu này
    const refQ = examDocs.find(d => d.questions[i])?.questions[i];
    let typeLabel = 'Trắc nghiệm 4-1';
    if (refQ) {
      const t = String(refQ.type || '').toLowerCase();
      if (t === '4-1' || t === 'trac_nghiem') typeLabel = 'Phần I (Trắc nghiệm 4-1)';
      else if (t === 'tf4' || t === 'dung_sai') typeLabel = 'Phần II (Đúng - Sai)';
      else if (t === 'sq' || t === 'tra_loi_ngan') typeLabel = 'Phần III (Trả lời ngắn)';
      else if (t === 'tl' || t === 'tu_luan') typeLabel = 'Phần IV (Tự luận)';
    }

    const row: any[] = [`Câu ${qNum}`, typeLabel];

    for (const doc of examDocs) {
      const q = doc.questions[i];
      if (q) {
        row.push(formatAnswerDisplay(q.type, q.answer, q.options));
      } else {
        row.push('-');
      }
    }
    matrixRows.push(row);
  }

  const wsSummary = XLSX.utils.aoa_to_sheet(matrixRows);

  // Căn chỉnh độ rộng cột tự động
  const colWidths: any[] = [
    { wch: 10 },  // STT
    { wch: 28 },  // Dạng câu
  ];
  for (let c = 0; c < examDocs.length; c++) {
    colWidths.push({ wch: 26 }); // Cột từng mã đề
  }
  wsSummary['!cols'] = colWidths;

  XLSX.utils.book_append_sheet(wb, wsSummary, 'BANG_DAP_AN_TONG_HOP');

  // -------------------------------------------------------------
  // SHEET 2: CHI TIẾT ĐÁP ÁN TỪNG CÂU VÀ NỘI DUNG (DETAIL VIEW)
  // -------------------------------------------------------------
  const detailRows: any[][] = [];
  detailRows.push(['MÃ ĐỀ', 'CÂU', 'DẠNG CÂU', 'MỨC ĐỘ', 'BÀI HỌC', 'ĐÁP ÁN ĐÚNG', 'NỘI DUNG CÂU HỎI']);

  for (const doc of examDocs) {
    for (let i = 0; i < doc.questions.length; i++) {
      const q = doc.questions[i];
      const qNum = i + 1;
      // Keep editable source in Excel rather than discarding math delimiters.
      const cleanContent = String(q.content ?? '').trim();

      detailRows.push([
        doc.maDe,
        `Câu ${qNum}`,
        q.type,
        q.level || 'NB',
        q.lesson || '',
        formatAnswerDisplay(q.type, q.answer, q.options),
        cleanContent
      ]);
    }
  }

  const wsDetail = XLSX.utils.aoa_to_sheet(detailRows);
  wsDetail['!cols'] = [
    { wch: 10 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 25 },
    { wch: 28 },
    { wch: 70 }
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'CHI_TIET_CAU_HOI');

  // Xuất file dạng Uint8Array tương thích 100% môi trường Cloudflare Pages, Node.js và Web
  const excelBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Uint8Array(excelBuffer);
}

export interface WordImportResultRow {
  stt: number;
  questionNumber: string;
  questionLabel: string;
  sourceLine: number | string;
  lesson: string;
  level: string;
  type: string;
  content: string;
  answer: string;
  hasImage: string;
  formulaCount: number;
  statusCode: 'SAVED' | 'READY' | 'ERROR_SKIPPED' | 'DELETED' | string;
  statusText: string;
  errorReasons: string;
}

export interface WordImportResultMeta {
  fileName?: string;
  timestamp?: string;
  saved?: boolean;
  importKey?: string;
  globalIssues?: Array<{ kind?: string; reason?: string }>;
}

/**
 * Sinh file Excel (.xlsx) báo cáo kết quả kiểm tra / import từng câu hỏi từ file Word.
 * Ghi rõ trạng thái từng câu (Đã lưu / Hợp lệ / Không lưu do lỗi / Đã xóa) và nguyên nhân lỗi chi tiết.
 */
export function generateWordImportResultExcel(
  rows: WordImportResultRow[],
  meta: WordImportResultMeta = {}
): Uint8Array {
  const wb = XLSX.utils.book_new();
  const safeRows = Array.isArray(rows) ? rows : [];
  const fileName = String(meta.fileName || 'Cau_Hoi_Word.docx');
  const timestamp = String(
    meta.timestamp ||
      new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
  );

  const successCount = safeRows.filter(
    r => r.statusCode === 'SAVED' || r.statusCode === 'READY'
  ).length;
  const failedCount = safeRows.length - successCount;

  const sheetRows: any[][] = [
    ['BÁO CÁO KẾT QUẢ IMPORT CÂU HỎI TỪ FILE WORD (.DOCX)'],
    ['Tệp Word nguồn:', fileName],
    ['Thời gian thực hiện:', timestamp],
    [
      'Trạng thái phiên:',
      meta.saved
        ? `Đã hoàn tất lưu vào Ngân hàng câu hỏi${meta.importKey ? ' (Mã xác nhận: ' + meta.importKey + ')' : ''}`
        : 'Đang xem trước / Kiểm tra trước khi lưu'
    ],
    ['Tổng số câu hỏi trong file:', safeRows.length],
    [
      meta.saved ? 'Số câu đã lưu thành công:' : 'Số câu hợp lệ (sẵn sàng lưu):',
      successCount
    ],
    [
      meta.saved
        ? 'Số câu không lưu (do lỗi định dạng hoặc đã xóa):'
        : 'Số câu có lỗi / đã xóa:',
      failedCount
    ]
  ];

  if (Array.isArray(meta.globalIssues) && meta.globalIssues.length > 0) {
    sheetRows.push([
      'Cảnh báo cấp tài liệu:',
      meta.globalIssues.map(x => x.reason || '').filter(Boolean).join(' | ')
    ]);
  }

  sheetRows.push([]);
  sheetRows.push([
    'STT',
    'CÂU SỐ (WORD)',
    'DÒNG WORD',
    'BÀI HỌC',
    'MỨC ĐỘ',
    'LOẠI CÂU',
    'TRẠNG THÁI IMPORT',
    'NGUYÊN NHÂN LỖI / GHI CHÚ',
    'ĐÁP ÁN NHẬN DIỆN',
    'HÌNH ẢNH',
    'SỐ CÔNG THỨC',
    'NỘI DUNG CÂU HỎI'
  ]);

  for (const r of safeRows) {
    sheetRows.push([
      r.stt,
      r.questionLabel,
      r.sourceLine,
      r.lesson || '',
      r.level || '',
      r.type || '',
      r.statusText,
      r.errorReasons || (r.statusCode === 'SAVED' ? 'Đã lưu thành công vào ngân hàng' : 'Đạt chuẩn định dạng'),
      formatAnswerDisplay(r.type, r.answer),
      r.hasImage,
      r.formulaCount,
      String(r.content || '').trim()
    ]);
  }

  const wsMain = XLSX.utils.aoa_to_sheet(sheetRows);
  wsMain['!cols'] = [
    { wch: 6 },
    { wch: 15 },
    { wch: 12 },
    { wch: 18 },
    { wch: 10 },
    { wch: 12 },
    { wch: 30 },
    { wch: 52 },
    { wch: 20 },
    { wch: 16 },
    { wch: 15 },
    { wch: 65 }
  ];
  XLSX.utils.book_append_sheet(wb, wsMain, 'KET_QUA_IMPORT');

  const errorRows = safeRows.filter(
    r => r.statusCode !== 'SAVED' && r.statusCode !== 'READY'
  );
  if (errorRows.length > 0) {
    const errSheet: any[][] = [
      ['DANH SÁCH CÁC CÂU HỎI BỊ LỖI HOẶC KHÔNG ĐƯỢC LƯU'],
      ['Tệp Word nguồn:', fileName, 'Số câu lỗi / không lưu:', errorRows.length],
      [],
      [
        'STT',
        'CÂU SỐ (WORD)',
        'DÒNG WORD',
        'TRẠNG THÁI',
        'NGUYÊN NHÂN LỖI CỤ THỂ',
        'BÀI HỌC',
        'MỨC ĐỘ',
        'LOẠI CÂU',
        'ĐÁP ÁN ĐANG CÓ',
        'NỘI DUNG CÂU HỎI'
      ]
    ];
    errorRows.forEach((r, idx) => {
      errSheet.push([
        idx + 1,
        r.questionLabel,
        r.sourceLine,
        r.statusText,
        r.errorReasons || 'Lỗi định dạng hoặc đã xóa',
        r.lesson || '',
        r.level || '',
        r.type || '',
        r.answer || '',
        String(r.content || '').trim()
      ]);
    });
    const wsErr = XLSX.utils.aoa_to_sheet(errSheet);
    wsErr['!cols'] = [
      { wch: 6 },
      { wch: 15 },
      { wch: 12 },
      { wch: 30 },
      { wch: 55 },
      { wch: 18 },
      { wch: 10 },
      { wch: 12 },
      { wch: 18 },
      { wch: 65 }
    ];
    XLSX.utils.book_append_sheet(wb, wsErr, 'CAU_LOI_CAN_SUA');
  }

  const excelBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Uint8Array(excelBuffer);
}

function estimateWrappedRowHeight(cells: Array<{ text: any; colWidth: number }>, minHeight = 24, maxHeight = 200): number {
  let maxLines = 1;
  for (const item of cells) {
    const raw = String(item.text ?? '');
    if (!raw) continue;
    const usableChars = Math.max(8, Math.floor((item.colWidth || 20) * 0.88));
    const paragraphs = raw.split(/\r?\n/);
    let lines = 0;
    for (const para of paragraphs) {
      lines += Math.max(1, Math.ceil(para.length / usableChars));
    }
    if (lines > maxLines) maxLines = lines;
  }
  return Math.max(minHeight, Math.min(maxHeight, maxLines * 15 + 10));
}

/**
 * Sinh file Excel (.xlsx) được định dạng khoa học, đẹp, rõ ràng bằng ExcelJS
 * (header banner, hộp thông số tổng quan, đóng băng tiêu đề, AutoFilter, màu sắc phân biệt
 * trạng thái từng câu, căn lề chuẩn, tự động xuống dòng & tính chiều cao hàng).
 */
export async function generateStyledWordImportResultExcel(
  rows: WordImportResultRow[],
  meta: WordImportResultMeta = {},
  excelJsLib?: any
): Promise<Uint8Array> {
  const ExcelNS = excelJsLib || (globalThis as any).ExcelJS;
  if (!ExcelNS || typeof ExcelNS.Workbook !== 'function') {
    return generateWordImportResultExcel(rows, meta);
  }

  const workbook = new ExcelNS.Workbook();
  workbook.creator = 'Hệ thống Kiểm tra Trực tuyến';
  workbook.created = new Date();

  const safeRows = Array.isArray(rows) ? rows : [];
  const fileName = String(meta.fileName || 'Cau_Hoi_Word.docx');
  const timestamp = String(
    meta.timestamp ||
      new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
  );

  const successCount = safeRows.filter(
    r => r.statusCode === 'SAVED' || r.statusCode === 'READY'
  ).length;
  const errorSkippedCount = safeRows.filter(
    r => r.statusCode === 'ERROR_SKIPPED'
  ).length;
  const deletedCount = safeRows.filter(r => r.statusCode === 'DELETED').length;
  const failedCount = safeRows.length - successCount;

  const thinBorder = (argb = 'FFCBD5E1') => ({
    top: { style: 'thin', color: { argb } },
    left: { style: 'thin', color: { argb } },
    bottom: { style: 'thin', color: { argb } },
    right: { style: 'thin', color: { argb } }
  });

  // =========================================================================
  // SHEET 1: KET_QUA_IMPORT (Báo cáo tổng hợp + Chi tiết toàn bộ câu hỏi)
  // =========================================================================
  const wsMain = workbook.addWorksheet('KET_QUA_IMPORT');
  wsMain.pageSetup = {
    orientation: 'landscape',
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
  };

  const mainColWidths = [7, 14, 12, 22, 10, 12, 24, 46, 20, 14, 14, 62];
  wsMain.columns = mainColWidths.map(w => ({ width: w }));

  // Row 1: Title Banner
  wsMain.mergeCells('A1:L1');
  const titleCell = wsMain.getCell('A1');
  titleCell.value = 'BÁO CÁO KẾT QUẢ IMPORT CÂU HỎI TỪ TỆP WORD (.DOCX)';
  titleCell.font = { name: 'Arial', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } };
  wsMain.getRow(1).height = 34;

  // Row 2: Subtitle
  wsMain.mergeCells('A2:L2');
  const subCell = wsMain.getCell('A2');
  subCell.value = `Hệ thống Kiểm tra Trực tuyến  •  Thời gian xuất báo cáo: ${timestamp}`;
  subCell.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF1E293B' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center' };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  wsMain.getRow(2).height = 22;

  // Row 3: Spacer
  wsMain.getRow(3).height = 8;

  // Rows 4-6: Metadata & KPI Grid
  const styleMetaPair = (
    rowNum: number,
    pairs: Array<{
      labelRange: string;
      labelText: string;
      valRange: string;
      valText: any;
      labelBg?: string;
      valBg?: string;
      valColor?: string;
      valBold?: boolean;
      valAlign?: 'left' | 'center' | 'right';
    }>
  ) => {
    const row = wsMain.getRow(rowNum);
    row.height = 24;
    for (const p of pairs) {
      wsMain.mergeCells(p.labelRange);
      const lTopLeft = p.labelRange.split(':')[0];
      const lCell = wsMain.getCell(lTopLeft);
      lCell.value = p.labelText;
      lCell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF334155' } };
      lCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      lCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: p.labelBg || 'FFF1F5F9' } };

      wsMain.mergeCells(p.valRange);
      const vTopLeft = p.valRange.split(':')[0];
      const vCell = wsMain.getCell(vTopLeft);
      vCell.value = p.valText;
      vCell.font = {
        name: 'Arial',
        size: 10,
        bold: p.valBold !== false,
        color: { argb: p.valColor || 'FF0F172A' }
      };
      vCell.alignment = {
        vertical: 'middle',
        horizontal: p.valAlign || 'left',
        indent: p.valAlign === 'center' ? 0 : 1,
        wrapText: true
      };
      vCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: p.valBg || 'FFFFFFFF' } };
    }
    for (let c = 1; c <= 12; c++) {
      row.getCell(c).border = thinBorder('FFCBD5E1');
    }
  };

  styleMetaPair(4, [
    { labelRange: 'A4:B4', labelText: 'Tệp Word nguồn:', valRange: 'C4:F4', valText: fileName },
    {
      labelRange: 'G4:H4',
      labelText: 'Trạng thái phiên:',
      valRange: 'I4:L4',
      valText: meta.saved
        ? 'Đã lưu hoàn tất vào Ngân hàng câu hỏi'
        : 'Đang xem trước / Kiểm tra trước khi lưu',
      valBg: meta.saved ? 'FFDCFCE7' : 'FFFEF3C7',
      valColor: meta.saved ? 'FF166534' : 'FF92400E'
    }
  ]);

  styleMetaPair(5, [
    {
      labelRange: 'A5:B5',
      labelText: 'Mã xác nhận:',
      valRange: 'C5:F5',
      valText: meta.importKey || '— (Chưa lưu)',
      valColor: 'FF4338CA'
    },
    {
      labelRange: 'G5:H5',
      labelText: 'Tổng số câu trong tệp:',
      valRange: 'I5:L5',
      valText: `${safeRows.length} câu hỏi`,
      valBg: 'FFEEF2FF',
      valColor: 'FF3730A3'
    }
  ]);

  styleMetaPair(6, [
    {
      labelRange: 'A6:B6',
      labelText: meta.saved ? 'Đã lưu thành công:' : 'Hợp lệ (sẵn sàng lưu):',
      valRange: 'C6:D6',
      valText: `${successCount} câu`,
      labelBg: 'FFDCFCE7',
      valBg: 'FFDCFCE7',
      valColor: 'FF166534',
      valAlign: 'center'
    },
    {
      labelRange: 'E6:F6',
      labelText: 'Không lưu (do lỗi):',
      valRange: 'G6:H6',
      valText: `${errorSkippedCount} câu`,
      labelBg: errorSkippedCount > 0 ? 'FFFEE2E2' : 'FFF8FAFC',
      valBg: errorSkippedCount > 0 ? 'FFFEE2E2' : 'FFF8FAFC',
      valColor: errorSkippedCount > 0 ? 'FF991B1B' : 'FF475569',
      valAlign: 'center'
    },
    {
      labelRange: 'I6:J6',
      labelText: 'Đã xóa khi xem trước:',
      valRange: 'K6:L6',
      valText: `${deletedCount} câu`,
      labelBg: deletedCount > 0 ? 'FFFEF3C7' : 'FFF8FAFC',
      valBg: deletedCount > 0 ? 'FFFEF3C7' : 'FFF8FAFC',
      valColor: deletedCount > 0 ? 'FF92400E' : 'FF475569',
      valAlign: 'center'
    }
  ]);

  let currentRowNum = 7;
  if (Array.isArray(meta.globalIssues) && meta.globalIssues.length > 0) {
    wsMain.mergeCells(`A${currentRowNum}:B${currentRowNum}`);
    const gLabel = wsMain.getCell(`A${currentRowNum}`);
    gLabel.value = 'Cảnh báo cấu trúc tệp:';
    gLabel.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF991B1B' } };
    gLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
    gLabel.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    wsMain.mergeCells(`C${currentRowNum}:L${currentRowNum}`);
    const gVal = wsMain.getCell(`C${currentRowNum}`);
    const gText = meta.globalIssues.map(x => x.reason || '').filter(Boolean).join(' | ');
    gVal.value = gText;
    gVal.font = { name: 'Arial', size: 10, color: { argb: 'FF7F1D1D' } };
    gVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF2F2' } };
    gVal.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 };

    const gRow = wsMain.getRow(currentRowNum);
    gRow.height = estimateWrappedRowHeight([{ text: gText, colWidth: 180 }], 24, 90);
    for (let c = 1; c <= 12; c++) {
      gRow.getCell(c).border = thinBorder('FFFCA5A5');
    }
    currentRowNum++;
  }

  // Blank spacer before table
  wsMain.getRow(currentRowNum).height = 10;
  currentRowNum++;

  const headerRowNum = currentRowNum;
  const mainHeaders = [
    'STT',
    'CÂU SỐ (WORD)',
    'DÒNG WORD',
    'BÀI HỌC',
    'MỨC ĐỘ',
    'LOẠI CÂU',
    'TRẠNG THÁI IMPORT',
    'NGUYÊN NHÂN LỖI / GHI CHÚ',
    'ĐÁP ÁN NHẬN DIỆN',
    'HÌNH ẢNH',
    'SỐ CÔNG THỨC',
    'NỘI DUNG CÂU HỎI'
  ];
  const hRow = wsMain.getRow(headerRowNum);
  hRow.values = mainHeaders;
  hRow.height = 30;
  hRow.eachCell((cell: any) => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = thinBorder('FF1E40AF');
  });

  wsMain.views = [{ state: 'frozen', ySplit: headerRowNum }];
  wsMain.autoFilter = {
    from: { row: headerRowNum, column: 1 },
    to: { row: headerRowNum, column: 12 }
  };
  wsMain.pageSetup.printTitlesRow = `${headerRowNum}:${headerRowNum}`;

  safeRows.forEach((r, idx) => {
    const isOk = r.statusCode === 'SAVED' || r.statusCode === 'READY';
    const isDeleted = r.statusCode === 'DELETED';
    const noteText =
      r.errorReasons ||
      (r.statusCode === 'SAVED'
        ? 'Đã lưu thành công vào ngân hàng câu hỏi'
        : r.statusCode === 'READY'
        ? 'Đạt chuẩn định dạng, sẵn sàng lưu'
        : 'Lỗi định dạng hoặc đã xóa');
    const answerText = formatAnswerDisplay(r.type, r.answer);
    const contentText = String(r.content || '').trim();

    const rowValues = [
      r.stt,
      r.questionLabel,
      r.sourceLine,
      r.lesson || '',
      r.level || '',
      r.type || '',
      r.statusText,
      noteText,
      answerText,
      r.hasImage,
      r.formulaCount,
      contentText
    ];
    const dRow = wsMain.addRow(rowValues);
    dRow.height = estimateWrappedRowHeight([
      { text: r.lesson || '', colWidth: mainColWidths[3] },
      { text: noteText, colWidth: mainColWidths[7] },
      { text: answerText, colWidth: mainColWidths[8] },
      { text: contentText, colWidth: mainColWidths[11] }
    ]);

    const baseBg = !isOk
      ? isDeleted
        ? 'FFFFFBEB'
        : 'FFFEF2F2'
      : idx % 2 === 1
      ? 'FFF8FAFC'
      : 'FFFFFFFF';

    dRow.eachCell({ includeEmpty: true }, (cell: any, colNum: number) => {
      let cellBg = baseBg;
      let fontColor = 'FF0F172A';
      let isBold = false;

      if (colNum === 2) isBold = true;
      if (colNum === 7) {
        isBold = true;
        if (isOk) {
          cellBg = 'FFDCFCE7';
          fontColor = 'FF166534';
        } else if (isDeleted) {
          cellBg = 'FFFEF3C7';
          fontColor = 'FF92400E';
        } else {
          cellBg = 'FFFEE2E2';
          fontColor = 'FF991B1B';
        }
      } else if (colNum === 8 && !isOk) {
        isBold = !isDeleted;
        fontColor = isDeleted ? 'FF92400E' : 'FF991B1B';
      } else if (colNum === 8 && isOk) {
        fontColor = 'FF475569';
      }

      const centerCols = new Set([1, 2, 3, 5, 6, 7, 10, 11]);
      cell.font = { name: 'Arial', size: 10, bold: isBold, color: { argb: fontColor } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: cellBg } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: centerCols.has(colNum) ? 'center' : 'left',
        wrapText: true
      };
      cell.border = thinBorder(!isOk && !isDeleted ? 'FFFECACA' : 'FFCBD5E1');
    });
  });

  // =========================================================================
  // SHEET 2: CAU_LOI_CAN_SUA (Nếu có câu lỗi hoặc đã xóa)
  // =========================================================================
  const errorRows = safeRows.filter(
    r => r.statusCode !== 'SAVED' && r.statusCode !== 'READY'
  );
  if (errorRows.length > 0) {
    const wsErr = workbook.addWorksheet('CAU_LOI_CAN_SUA');
    wsErr.pageSetup = {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '4:4',
      margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
    };

    const errColWidths = [7, 14, 12, 24, 50, 20, 10, 12, 20, 62];
    wsErr.columns = errColWidths.map(w => ({ width: w }));

    wsErr.mergeCells('A1:J1');
    const errTitle = wsErr.getCell('A1');
    errTitle.value = 'DANH SÁCH CÂU HỎI LỖI / KHÔNG ĐƯỢC LƯU CẦN KIỂM TRA LẠI';
    errTitle.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    errTitle.alignment = { vertical: 'middle', horizontal: 'center' };
    errTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB91C1C' } };
    wsErr.getRow(1).height = 32;

    wsErr.mergeCells('A2:J2');
    const errSub = wsErr.getCell('A2');
    errSub.value = `Tệp Word nguồn: ${fileName}  •  Tổng số câu cần xử lý: ${errorRows.length} câu  •  Tổng số câu lỗi trong file: ${failedCount}`;
    errSub.font = { name: 'Arial', size: 10, bold: true, italic: true, color: { argb: 'FF7F1D1D' } };
    errSub.alignment = { vertical: 'middle', horizontal: 'center' };
    errSub.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF2F2' } };
    wsErr.getRow(2).height = 22;

    wsErr.getRow(3).height = 8;

    const errHeaderRow = wsErr.getRow(4);
    errHeaderRow.values = [
      'STT',
      'CÂU SỐ (WORD)',
      'DÒNG WORD',
      'TRẠNG THÁI',
      'NGUYÊN NHÂN LỖI CỤ THỂ',
      'BÀI HỌC',
      'MỨC ĐỘ',
      'LOẠI CÂU',
      'ĐÁP ÁN ĐANG CÓ',
      'NỘI DUNG CÂU HỎI'
    ];
    errHeaderRow.height = 30;
    errHeaderRow.eachCell((cell: any) => {
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF991B1B' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = thinBorder('FF7F1D1D');
    });

    wsErr.views = [{ state: 'frozen', ySplit: 4 }];
    wsErr.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4, column: 10 }
    };

    errorRows.forEach((r, idx) => {
      const reasonText = r.errorReasons || 'Lỗi định dạng hoặc đã xóa khi xem trước';
      const contentText = String(r.content || '').trim();
      const row = wsErr.addRow([
        idx + 1,
        r.questionLabel,
        r.sourceLine,
        r.statusText,
        reasonText,
        r.lesson || '',
        r.level || '',
        r.type || '',
        r.answer || '',
        contentText
      ]);
      row.height = estimateWrappedRowHeight([
        { text: reasonText, colWidth: errColWidths[4] },
        { text: r.lesson || '', colWidth: errColWidths[5] },
        { text: contentText, colWidth: errColWidths[9] }
      ]);
      const isDeleted = r.statusCode === 'DELETED';
      const rowBg = isDeleted ? 'FFFFFBEB' : idx % 2 === 1 ? 'FFFEF2F2' : 'FFFFFFFF';
      row.eachCell({ includeEmpty: true }, (cell: any, colNum: number) => {
        const centerCols = new Set([1, 2, 3, 4, 7, 8]);
        const isReason = colNum === 5;
        const isStatus = colNum === 4;
        cell.font = {
          name: 'Arial',
          size: 10,
          bold: colNum === 2 || isReason || isStatus,
          color: {
            argb: isStatus || isReason
              ? (isDeleted ? 'FF92400E' : 'FF991B1B')
              : 'FF0F172A'
          }
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: {
            argb: isStatus ? (isDeleted ? 'FFFEF3C7' : 'FFFEE2E2') : rowBg
          }
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: centerCols.has(colNum) ? 'center' : 'left',
          wrapText: true
        };
        cell.border = thinBorder('FFFECACA');
      });
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

