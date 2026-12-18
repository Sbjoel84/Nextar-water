import { useEffect, useRef, useState } from "react";
import { Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useFactoryId, useFactorySettings } from "@/lib/use-factory";
import { fmtDateTime } from "@/lib/format";
import { BRAND_BLUE, CONTACT_LINE, TAGLINE } from "@/lib/letterhead";

// "Print report" for whatever page or popup is open: the title, the tab and
// filters in use, the summary figures and every table and card list currently
// on screen, laid out as a plain black-on-white report. Buttons, icons and the empty action columns are dropped. Printing
// goes through a hidden iframe, so the browser's dialog can also "Save as PDF".

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;

// Card title above a table, if there is one.
function tableHeading(table: Element, root: Element): string {
  let node: Element | null = table.parentElement;
  while (node && node !== root) {
    const title = node.querySelector(".leading-none.tracking-tight, h2, h3");
    if (title && title.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING) {
      return title.textContent?.trim() ?? "";
    }
    node = node.parentElement;
  }
  return "";
}

function cleanTable(table: HTMLTableElement): string | null {
  const copy = table.cloneNode(true) as HTMLTableElement;
  copy.querySelectorAll("input, select, textarea").forEach((el) => {
    const v = (el as HTMLInputElement).value ?? "";
    el.replaceWith(document.createTextNode(v));
  });
  // Icons go; a button keeps its text (the #ID tags are buttons), so the
  // icon-only action buttons end up empty and their column is dropped below.
  copy.querySelectorAll("svg, [role=checkbox]").forEach((el) => el.remove());
  copy.querySelectorAll("button").forEach((el) => {
    el.replaceWith(document.createTextNode(el.textContent?.trim() ?? ""));
  });

  const rows = Array.from(copy.rows);
  if (rows.length === 0) return null;
  // Drop columns that are empty from top to bottom (the action-button column).
  const width = Math.max(...rows.map((r) => r.cells.length));
  for (let c = width - 1; c >= 0; c--) {
    const empty = rows.every((r) => !r.cells[c] || !r.cells[c].textContent?.trim());
    if (empty) rows.forEach((r) => r.cells[c] && r.deleteCell(c));
  }
  const bodyRows = Array.from(copy.tBodies).flatMap((b) => Array.from(b.rows));
  if (bodyRows.length === 0) return null;

  const cell = (td: HTMLTableCellElement, tag: "th" | "td") => {
    const align = td.className.includes("text-right") ? ' class="r"' : "";
    const span = td.colSpan > 1 ? ` colspan="${td.colSpan}"` : "";
    return `<${tag}${align}${span}>${esc(td.textContent?.replace(/\s+/g, " ").trim() ?? "")}</${tag}>`;
  };
  const head = copy.tHead
    ? Array.from(copy.tHead.rows)
        .map(
          (r) =>
            `<tr>${Array.from(r.cells)
              .map((c) => cell(c, "th"))
              .join("")}</tr>`,
        )
        .join("")
    : "";
  const body = bodyRows
    .map(
      (r) =>
        `<tr>${Array.from(r.cells)
          .map((c) => cell(c, "td"))
          .join("")}</tr>`,
    )
    .join("");
  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

// Card lists (low stock, recent returns, activity feeds) print as one column.
function cleanList(list: Element): string | null {
  const rows = Array.from(list.children)
    .map((li) => {
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      const parts: string[] = [];
      while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? "");
      return parts.join(" ").replace(/\s+/g, " ").trim();
    })
    .filter(Boolean);
  if (rows.length === 0) return null;
  return `<table><tbody>${rows.map((r) => `<tr><td>${esc(r)}</td></tr>`).join("")}</tbody></table>`;
}

// The active tab and whatever the filter boxes are set to, so a printed sheet
// says what it is showing.
function viewDetails(root: Element): string[] {
  const details = Array.from(root.querySelectorAll("[role=tab][data-state=active]"))
    .filter(visible)
    .map((t) => t.textContent?.trim() ?? "");
  root.querySelectorAll("input, [role=combobox]").forEach((el) => {
    if (!visible(el) || el.closest("table, form")) return;
    const input = el instanceof HTMLInputElement ? el : null;
    if (input && ["checkbox", "radio", "file", "password", "hidden"].includes(input.type)) return;
    const value = (input ? input.value : el.textContent)?.trim();
    if (!value) return;
    const label = el.parentElement?.querySelector("label")?.textContent?.trim();
    const search = input?.placeholder.startsWith("Search") ? "Search" : "";
    details.push(label || search ? `${label || search}: ${value}` : value);
  });
  return details.filter(Boolean);
}

function buildReport(root: Element, company: string, logo: string): string | null {
  const title = root.querySelector("h1, h2")?.textContent?.trim() || document.title;
  const details = viewDetails(root);

  // Summary tiles: an uppercase label with the figure right below it.
  const figures = Array.from(root.querySelectorAll(".uppercase.tracking-wider"))
    .filter((l) => visible(l) && !l.closest("table"))
    .map((l) => ({
      label: l.textContent?.trim() ?? "",
      value: l.nextElementSibling?.textContent?.trim() ?? "",
    }))
    .filter((f) => f.label && f.value);

  const sections = Array.from(root.querySelectorAll("table, ul"))
    .filter((el) => visible(el) && !el.parentElement?.closest("table, ul"))
    .map((el) => {
      const html = el instanceof HTMLTableElement ? cleanTable(el) : cleanList(el);
      const heading = tableHeading(el, root);
      return html ? { heading: heading === title ? "" : heading, html } : null;
    })
    .filter((s): s is { heading: string; html: string } => !!s);

  if (figures.length === 0 && sections.length === 0) return null;

  // Sheets with many columns (the salary sheet) need the paper sideways.
  const wide = Array.from(root.querySelectorAll("table")).some(
    (t) => visible(t) && (t.rows[0]?.cells.length ?? 0) > 12,
  );

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 24px; font-size: 11px; }
  header { border-bottom: 2px solid ${BRAND_BLUE}; padding-bottom: 8px; margin-bottom: 16px; }
  .letterhead { text-align: center; margin-bottom: 8px; }
  .letterhead img { max-height: 46px; max-width: 160px; }
  .tagline { font-weight: bold; color: ${BRAND_BLUE}; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .company { font-size: 12px; font-weight: bold; }
  h1 { font-size: 18px; margin: 4px 0; }
  .meta { color: #444; }
  .figures { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 16px; }
  .fig { border: 1px solid #999; padding: 6px 8px; }
  .fig .l { font-size: 9px; text-transform: uppercase; color: #444; }
  .fig .v { font-size: 13px; font-weight: bold; margin-top: 2px; }
  h2 { font-size: 13px; margin: 18px 0 6px; }
  table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: ${BRAND_BLUE}; color: #fff; }
  .r { text-align: right; }
  @page { margin: 12mm; }
  ${wide ? "@page { size: landscape; margin: 6mm; } body { margin: 0; font-size: 7px; } th, td { padding: 2px; }" : ""}
</style></head><body>
<header>
  <div class="letterhead">
    <img src="${esc(logo).replace(/"/g, "&quot;")}" alt="">
    <div class="tagline">${TAGLINE}</div>
    <div>${esc(CONTACT_LINE)}</div>
  </div>
  ${company ? `<div class="company">${esc(company)}</div>` : ""}
  <h1>${esc(title)}</h1>
  ${details.length ? `<div class="meta">${esc(details.join(" · "))}</div>` : ""}
  <div class="meta">Printed ${esc(fmtDateTime(new Date()))}</div>
</header>
${
  figures.length
    ? `<div class="figures">${figures
        .map(
          (f) =>
            `<div class="fig"><div class="l">${esc(f.label)}</div><div class="v">${esc(f.value)}</div></div>`,
        )
        .join("")}</div>`
    : ""
}
${sections.map((s) => `${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}${s.html}`).join("\n")}
</body></html>`;
}

function usePrintReport() {
  const { data: factoryId } = useFactoryId();
  const settings = useFactorySettings(factoryId);

  return (root: Element | null) => {
    const logo = new URL(
      settings.data?.logo_url || "/assets/nextar-logo.jpeg",
      window.location.origin,
    ).href;
    const html = root && buildReport(root, settings.data?.company_name ?? "", logo);
    if (!html) {
      toast.error("Nothing here to print yet");
      return;
    }
    const frame = document.createElement("iframe");
    frame.style.position = "fixed";
    frame.style.width = "0";
    frame.style.height = "0";
    frame.style.border = "0";
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    const win = frame.contentWindow!;
    win.onafterprint = () => frame.remove();
    const print = () => {
      win.focus();
      win.print();
    };
    // The logo has to be in before the print dialog takes its picture.
    const img = doc.querySelector("img");
    if (!img || img.complete) print();
    else img.onload = img.onerror = print;
  };
}

export function PrintPageReport() {
  const print = usePrintReport();

  return (
    <Button
      variant="outline"
      size="sm"
      className="gap-2"
      onClick={() => print(document.querySelector("main"))}
      title="Print a report of this page"
    >
      <Printer className="h-4 w-4" />
      <span className="hidden sm:inline">Print report</span>
    </Button>
  );
}

// A popup covers the top bar, so popups that show records carry their own
// button. Left out where the popup only has an entry form, or already offers a
// print of its own (statements, goods received notes).
function wantsPrint(dialog: Element): boolean {
  const hasRecords = Array.from(dialog.querySelectorAll("table")).some(
    (t) => !t.querySelector("tbody input, tbody select, tbody textarea, tbody [role=combobox]"),
  );
  const hasOwnPrint = Array.from(dialog.querySelectorAll("button")).some(
    (b) => !b.closest("[data-print-dialog]") && /\bprint\b/i.test(`${b.textContent} ${b.title}`),
  );
  return hasRecords && !hasOwnPrint;
}

export function PrintDialogReport() {
  const print = usePrintReport();
  const marker = useRef<HTMLSpanElement>(null);
  const [dialog, setDialog] = useState<Element | null>(null);

  useEffect(() => {
    const el = marker.current?.closest("[role=dialog]");
    if (!el) return;
    // Records usually arrive after the popup opens, and tabs swap them.
    const check = () => setDialog(wantsPrint(el) ? el : null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <span ref={marker} className="hidden" />
      {dialog && (
        <div data-print-dialog className="flex justify-end">
          <Button variant="outline" size="sm" className="gap-2" onClick={() => print(dialog)}>
            <Printer className="h-4 w-4" /> Print report
          </Button>
        </div>
      )}
    </>
  );
}
