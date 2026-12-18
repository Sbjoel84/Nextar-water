import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { drawLogoHeader, outputPdf, type PdfAction } from "@/lib/pdf";
import { BRAND_BLUE_RGB } from "@/lib/letterhead";
import { amountInWords, padNumber, type LpoData, type VoucherData } from "@/lib/vouchers";

// The two documents, laid out like the printed Nextar booklets. Signatures,
// audit ticks and the bank reference are left for people to fill in by hand.

const LEFT = 40;
const money = (n: number) =>
  n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso: string) => (iso ? iso.split("-").reverse().join("/") : "");

async function start(title: string, logoUrl: string | null | undefined) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const right = pageW - LEFT;
  const top = await drawLogoHeader(doc, logoUrl, 40, 150, 46);
  doc.setFillColor(...BRAND_BLUE_RGB);
  doc.rect(LEFT, top, right - LEFT, 22, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(255);
  doc.text(title, pageW / 2, top + 15, { align: "center" });
  doc.setTextColor(0);
  doc.setFont("helvetica", "normal");
  return { doc, right, y: top + 34 };
}

function field(doc: jsPDF, label: string, value: string, x: number, y: number, w: number) {
  doc.setFontSize(8);
  doc.setTextColor(90);
  doc.text(label, x, y);
  doc.setTextColor(0);
  doc.setDrawColor(150);
  doc.rect(x, y + 4, w, 18);
  doc.setFontSize(10);
  const line = (doc.splitTextToSize(value, w - 10) as string[])[0] ?? "";
  doc.text(line, x + 5, y + 16);
}

function signBox(
  doc: jsPDF,
  title: string,
  note: string,
  name: string,
  x: number,
  y: number,
  w: number,
) {
  doc.setDrawColor(150);
  doc.rect(x, y, w, 68);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.text(title, x + 5, y + 12, { maxWidth: w - 10 });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  if (note) doc.text(note, x + 5, y + 24, { maxWidth: w - 10 });
  doc.setFontSize(9);
  doc.text(`Name: ${name}`, x + 5, y + 48, { maxWidth: w - 10 });
  doc.text("Date & Sign:", x + 5, y + 62);
}

// Moves to a new page when the next block will not fit on this one.
function room(doc: jsPDF, y: number, needed: number) {
  if (y + needed <= doc.internal.pageSize.getHeight() - 20) return y;
  doc.addPage();
  return 40;
}

const lastY = (doc: jsPDF) =>
  (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

export async function generateVoucherPdf(
  v: VoucherData & { number: number; date: string; payee: string; logo_url?: string | null },
  action: PdfAction = "print",
) {
  const { doc, right, y: top } = await start("PAYMENT VOUCHER", v.logo_url);
  let y = top;
  const width = right - LEFT;
  const side = 140;
  const main = width - side - 10;

  field(doc, "Payee Name", v.payee, LEFT, y, main);
  field(doc, "NO.", padNumber(v.number), right - side, y, side);
  y += 34;
  field(doc, "Bank Name", v.bank_name, LEFT, y, main);
  field(doc, "DATE", day(v.date), right - side, y, side);
  y += 34;
  field(doc, "Account Number", v.account_number, LEFT, y, main);
  y += 34;

  const gross = v.lines.reduce((s, l) => s + l.amount, 0);
  const net = gross - v.previous_payment - v.deductions;
  const end = { halign: "right" as const };
  const total = (label: string, value: number, strong = false) => {
    const styles = { ...end, fontStyle: strong ? ("bold" as const) : ("normal" as const) };
    return [
      { content: label, styles },
      { content: value ? money(value) : "-", styles },
    ];
  };
  autoTable(doc, {
    startY: y,
    margin: { left: LEFT, right: LEFT },
    theme: "grid",
    head: [["PAYMENT DESCRIPTION", "AMOUNT (N)"]],
    body: [
      ...v.lines.map((l) => [l.description, { content: money(l.amount), styles: end }]),
      ...Array.from({ length: Math.max(0, 5 - v.lines.length) }, () => ["", ""]),
      total("GROSS AMOUNT", gross, true),
      total("Less: Previous Payment (if any)", v.previous_payment),
      total("Less: WHT/Deductions (if applicable)", v.deductions),
      total("NET AMOUNT TO PAY NOW", net, true),
    ],
    styles: { fontSize: 9, cellPadding: 4, lineColor: 150, textColor: 0 },
    headStyles: { fillColor: BRAND_BLUE_RGB, textColor: 255 },
    columnStyles: { 1: { cellWidth: 110 } },
  });
  y = room(doc, lastY(doc) + 6, 260);

  doc.setFontSize(9);
  doc.text(`Amount in words: ${amountInWords(net)}`, LEFT, y + 6, { maxWidth: width });
  y += 30;
  field(doc, "Expense Category / GL Code", v.category, LEFT, y, width);
  y += 40;

  const tick = (label: string, on: boolean, x: number, ty: number) => {
    doc.setDrawColor(90);
    doc.rect(x, ty - 8, 10, 10);
    if (on) {
      doc.line(x + 2, ty - 6, x + 8, ty);
      doc.line(x + 8, ty - 6, x + 2, ty);
    }
    doc.setFontSize(8.5);
    doc.text(label, x + 15, ty);
  };
  const column = (title: string, x: number, options: string[], chosen: string) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text(title, x, y);
    doc.setFont("helvetica", "normal");
    options.forEach((o, i) => tick(o, o === chosen, x, y + 18 + i * 15));
  };
  column(
    "INSTALLMENT TRACKER",
    LEFT,
    ["1st Installment", "2nd Installment", "3rd Installment", "Final Payment"],
    v.installment,
  );
  column("MODE OF PAYMENT", LEFT + 150, ["Bank Transfer", "Cash", "Cheque"], v.mode);
  if (v.cheque_number) doc.text(`Cheque No: ${v.cheque_number}`, LEFT + 150, y + 63);
  column(
    "AUDIT CHECKLIST (Internal Control)",
    LEFT + 295,
    [
      "LPO Attached & Verified",
      "GRN Attached & Verified",
      "Invoice Attached & Calculations Checked",
      "Goods Certified Okay by QC",
    ],
    "",
  );
  y += 84;

  const box = (width - 16) / 3;
  signBox(
    doc,
    "PREPARED BY: (Accountant)",
    "I certify that the calculations are correct",
    v.prepared_by,
    LEFT,
    y,
    box,
  );
  signBox(
    doc,
    "AUDITED BY: (Internal Control)",
    "I certify that all documents attached are valid",
    "",
    LEFT + box + 8,
    y,
    box,
  );
  signBox(
    doc,
    "AUTHORIZED BY: (Chairman/Director)",
    "Payment Approved",
    "",
    LEFT + 2 * (box + 8),
    y,
    box,
  );
  y += 82;
  field(doc, "Bank Ref. No. (Post Payment)", "", LEFT, y, width);

  outputPdf(doc, `payment-voucher-${padNumber(v.number)}.pdf`, action);
}

export async function generateLpoPdf(
  v: LpoData & { number: number; date: string; vendor: string; logo_url?: string | null },
  action: PdfAction = "print",
) {
  const { doc, right, y: top } = await start("LOCAL PURCHASE ORDER (LPO)", v.logo_url);
  let y = top;
  const width = right - LEFT;
  const quarter = (width - 30) / 4;

  field(doc, "Date", day(v.date), LEFT, y, quarter);
  field(doc, "Requested By", v.requested_by, LEFT + quarter + 10, y, quarter);
  field(doc, "Delivery Date", day(v.delivery_date), LEFT + 2 * (quarter + 10), y, quarter);
  field(doc, "LPO No.", padNumber(v.number), LEFT + 3 * (quarter + 10), y, quarter);
  y += 42;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("VENDOR / SUPPLIER DETAILS", LEFT, y);
  doc.setFont("helvetica", "normal");
  y += 14;
  field(doc, "Company's Name", v.vendor, LEFT, y, width);
  y += 32;
  field(doc, "Address", v.address, LEFT, y, width);
  y += 32;
  const half = (width - 10) / 2;
  field(doc, "Contact Person", v.contact_person, LEFT, y, half);
  field(doc, "Phone", v.phone, LEFT + half + 10, y, half);
  y += 34;
  if (v.mode) {
    field(doc, "Mode of Payment", v.mode, LEFT, y, half);
    if (v.cheque_number) field(doc, "Cheque No.", v.cheque_number, LEFT + half + 10, y, half);
    y += 34;
  }

  const total = v.items.reduce((s, it) => s + it.amount, 0);
  const end = { halign: "right" as const };
  const strong = { ...end, fontStyle: "bold" as const };
  autoTable(doc, {
    startY: y,
    margin: { left: LEFT, right: LEFT },
    theme: "grid",
    head: [["S/N", "ITEM DESCRIPTION", "QTY", "UOM", "UNIT PRICE (N)", "AMOUNT (N)"]],
    body: [
      ...v.items.map((it, i) => [
        String(i + 1),
        it.description,
        it.qty ? it.qty.toLocaleString() : "",
        it.uom,
        { content: it.unit_price ? money(it.unit_price) : "", styles: end },
        { content: money(it.amount), styles: end },
      ]),
      ...Array.from({ length: Math.max(0, 5 - v.items.length) }, (_, i) => [
        String(v.items.length + i + 1),
        "",
        "",
        "",
        "",
        "",
      ]),
      [
        { content: "TOTAL", colSpan: 5, styles: strong },
        { content: money(total), styles: strong },
      ],
    ],
    styles: { fontSize: 9, cellPadding: 5, lineColor: 150, textColor: 0 },
    headStyles: { fillColor: BRAND_BLUE_RGB, textColor: 255, fontSize: 8 },
    columnStyles: { 0: { cellWidth: 30 }, 4: { cellWidth: 85 }, 5: { cellWidth: 90 } },
  });
  y = room(doc, lastY(doc) + 18, 200);

  doc.setFontSize(10);
  const words = doc.splitTextToSize(`AMOUNT IN WORDS: ${amountInWords(total)}`, width) as string[];
  doc.text(words, LEFT, y);
  y += words.length * 13 + 14;

  doc.setFont("helvetica", "bold");
  doc.text("NOTE", LEFT, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  [
    "All items must be delivered in good condition and meet quality specifications",
    "Delivery must be made on or before the specification",
    "Attach this LPO to your invoice",
    "Payment will be made strictly according to the agreed payment terms/schedule specified in the contract or on the face of this LPO",
    "Any discrepancies in quantity or quality must be reported immediately",
  ].forEach((note, i) => {
    const lines = doc.splitTextToSize(`${i + 1}. ${note}`, width) as string[];
    y += 12;
    doc.text(lines, LEFT, y);
    y += (lines.length - 1) * 10;
  });
  y = room(doc, y + 18, 70);

  const box = (width - 16) / 3;
  signBox(doc, "Requested by:", "", v.prepared_by, LEFT, y, box);
  signBox(doc, "Reviewed by:", "", "", LEFT + box + 8, y, box);
  signBox(doc, "Approved by:", "", "", LEFT + 2 * (box + 8), y, box);

  outputPdf(doc, `lpo-${padNumber(v.number)}.pdf`, action);
}
