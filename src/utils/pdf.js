import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

const money = (value) =>
  new Intl.NumberFormat('es-SV', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);

export { money as formatPdfMoney };

export function downloadReportPdf({
  title = 'Reporte',
  subtitle = '',
  meta = [],
  kpis = [],
  tables = [],
  filename = 'reporte.pdf',
}) {
  const hasWideTable = tables.some((t) => (t.columns?.length || 0) > 6);
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: hasWideTable ? 'landscape' : 'portrait' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 36;
  let y = 0;

  const drawHeader = () => {
    doc.setFillColor(30, 64, 175);
    doc.rect(0, 0, pageW, 78, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(title, margin, 34);
    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.text(subtitle, margin, 52);
    }
    doc.setTextColor(31, 42, 55);
    y = 96;
  };

  drawHeader();

  if (meta.length) {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(91, 103, 117);
    meta.forEach((line) => {
      doc.text(String(line), margin, y);
      y += 13;
    });
    y += 6;
  }

  if (kpis.length) {
    const cols = kpis.length >= 4 ? 4 : kpis.length;
    const gap = 10;
    const boxW = (pageW - margin * 2 - gap * (cols - 1)) / cols;
    const boxH = 56;
    kpis.forEach((kpi, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = margin + col * (boxW + gap);
      const ky = y + row * (boxH + gap);
      const bad = String(kpi.tone || '') === 'bad';
      const good = String(kpi.tone || '') === 'good';
      doc.setFillColor(bad ? 255 : good ? 246 : 248, bad ? 248 : good ? 252 : 250, bad ? 248 : good ? 248 : 252);
      doc.setDrawColor(bad ? 240 : good ? 205 : 226, bad ? 210 : good ? 231 : 232, bad ? 210 : good ? 213 : 236);
      doc.roundedRect(x, ky, boxW, boxH, 5, 5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(91, 103, 117);
      doc.text(String(kpi.label || '').toUpperCase(), x + 10, ky + 17);
      doc.setFontSize(15);
      doc.setTextColor(bad ? 180 : good ? 22 : 31, bad ? 35 : good ? 101 : 42, bad ? 35 : good ? 84 : 55);
      doc.text(String(kpi.value ?? ''), x + 10, ky + 39);
    });
    y += Math.ceil(kpis.length / cols) * (boxH + gap) + 10;
  }

  tables.forEach((table) => {
    if (y > pageH - 100) {
      doc.addPage();
      y = 56;
    }
    if (table.title) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(31, 42, 55);
      doc.text(table.title, margin, y + 10);
      y += 18;
    }
    autoTable(doc, {
      head: [table.columns || []],
      body: table.rows || [],
      startY: y,
      margin: { left: margin, right: margin, top: 10, bottom: 42 },
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 8, cellPadding: 4, overflow: 'linebreak' },
      headStyles: { fillColor: [30, 64, 175], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: table.columnStyles || {},
    });
    y = (doc.lastAutoTable?.finalY || y) + 24;
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(120, 130, 145);
    doc.text(`Página ${p} de ${totalPages}`, pageW - margin, pageH - 18, { align: 'right' });
    doc.text('Control de entradas · Reporte generado por el sistema', margin, pageH - 18);
  }

  doc.save(filename);
}
