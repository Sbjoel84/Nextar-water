import { BRAND_BLUE } from "@/lib/letterhead";

// A full-page preview of what is being printed, with the print box opened over
// it. Cancelling the print box leaves the page on screen; it goes only when the
// user presses Close. Plain DOM, so PDF code outside React can open it too.

let closeOpen: (() => void) | null = null;

export function openPrintPreview(content: {
  // A PDF to show (an object URL, released on close) with its file name...
  pdf?: { url: string; filename: string };
  // ...or a ready HTML report.
  html?: string;
}) {
  closeOpen?.();
  const { pdf, html } = content;

  const overlay = document.createElement("div");
  overlay.setAttribute("role", "region");
  overlay.setAttribute("aria-label", "Print preview");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;background:#fff;pointer-events:auto;";
  // An open popup underneath must not treat use of the preview as a click
  // outside it, take the focus back, or block scrolling here.
  for (const type of ["pointerdown", "mousedown", "focusin", "wheel", "touchmove"]) {
    overlay.addEventListener(type, (e) => e.stopPropagation());
  }

  const frame = document.createElement("iframe");
  frame.title = "Print preview";
  frame.style.cssText = "flex:1;width:100%;border:0;background:#fff;";

  const print = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      // Browsers that can't print a framed PDF: open it on its own.
      if (pdf) window.open(pdf.url, "_blank");
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  function close() {
    window.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (pdf) URL.revokeObjectURL(pdf.url);
    closeOpen = null;
  }

  const bar = document.createElement("div");
  bar.style.cssText = `display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:8px 12px;background:${BRAND_BLUE};`;
  const heading = document.createElement("strong");
  heading.textContent = "Print preview";
  heading.style.cssText = "margin-right:auto;color:#fff;font-size:14px;";
  bar.appendChild(heading);

  const button = (label: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = `padding:6px 16px;border:1px solid #fff;border-radius:6px;background:#fff;color:${BRAND_BLUE};font-size:14px;font-weight:600;cursor:pointer;`;
    b.addEventListener("click", onClick);
    bar.appendChild(b);
  };
  button("Print", print);
  // Phones often can't show a PDF inside a page, so it can be saved too.
  if (pdf) {
    button("Download", () => {
      const a = document.createElement("a");
      a.href = pdf.url;
      a.download = pdf.filename;
      a.click();
    });
  }
  button("Close", close);

  // Open the print box once, when the page has loaded (pictures included). A
  // PDF viewer needs a moment more to draw.
  frame.addEventListener("load", () => setTimeout(print, pdf ? 300 : 0), { once: true });
  if (pdf) frame.src = pdf.url;
  else frame.srcdoc = html ?? "";

  overlay.append(bar, frame);
  document.body.appendChild(overlay);
  window.addEventListener("keydown", onKey, true);
  closeOpen = close;
}
