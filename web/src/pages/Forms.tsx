/**
 * Printed clinic forms that follow the clinic's own paper case file (A4):
 *  - Case sheet: 10 pages, patient details pre-filled, the rest left blank for the doctor to write by hand.
 *  - Prescription: patient details pre-filled, medicine rows left blank for the doctor's handwriting.
 *  - Bill: A4, A5 or 80 mm thermal.
 * Everything is HTML printed by the browser, so alignment is exact and the ₹ sign prints correctly.
 */
import { closePrintPage } from "../lib/pwa";
import { Printer } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from "../../../shared/domain";
import { amountInWords, splitGst } from "../../../shared/money";
import { useAuth } from "../lib/app";
import { ageOf, fmtDate, fmtDateTime, genderLabel, inr, istToday } from "../lib/format";
import { useApi } from "../lib/hooks";
import { Async, Button, Segmented, useDoctors } from "../components/ui";
import { logPrint } from "./Print";

const NAVY = "#1F3A8A";
const GREEN = "#15803D";

const FORM_CSS = `
  @page { size: A4; margin: 0; }
  .fm-wrap { background: #e9e7e1; padding: 16px 0 40px; min-height: 100vh; }
  .fm-sheet { width: 210mm; height: 297mm; margin: 0 auto 16px; background: #fff; color: #1e293b; padding: 13mm 18mm 0; box-sizing: border-box; position: relative; overflow: hidden;
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif; font-size: 9.6pt; line-height: 1.3; box-shadow: 0 1px 6px rgba(0,0,0,.15);
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .fm-sheet * { box-sizing: border-box; }
  .fm-lh { display: flex; align-items: center; gap: 4mm; padding-bottom: 3.2mm; border-bottom: 0.7mm solid ${GREEN}; }
  .fm-lh img { width: 16mm; height: 16mm; object-fit: contain; }
  .fm-lh .nm { font-size: 17pt; font-weight: 800; color: ${NAVY}; letter-spacing: .2px; line-height: 1.1; }
  .fm-lh .sub { font-size: 8.6pt; font-weight: 700; color: ${GREEN}; letter-spacing: 1.3px; margin-top: 1mm; }
  .fm-lh .fm-badge { margin-left: auto; border: 0.3mm solid #bbf7d0; background: #f0fdf4; border-radius: 1.5mm; padding: 2mm 3.5mm; text-align: center; }
  .fm-lh .fm-badge b { display: block; color: ${GREEN}; font-size: 9pt; letter-spacing: .3px; }
  .fm-lh .fm-badge span { font-size: 7.6pt; color: #475569; }
  .fm-hd { display: flex; align-items: flex-end; justify-content: space-between; padding: 1.5mm 0 3mm; border-bottom: 0.7mm solid ${GREEN}; }
  .fm-hd .nm { font-size: 14.5pt; font-weight: 800; color: ${NAVY}; }
  .fm-hd .tt { font-size: 8.4pt; font-weight: 700; color: ${NAVY}; }
  .fm-bar { background: ${NAVY}; color: #fff; font-weight: 700; font-size: 10pt; letter-spacing: .4px; padding: 2.1mm 3mm; border-radius: 1mm; margin: 4mm 0 3mm; }
  .fm-sub { background: #f1f5f9; border-left: 0.9mm solid ${GREEN}; font-weight: 700; font-size: 8.8pt; padding: 1.9mm 3mm; margin: 3mm 0 1mm; }
  .fm-row { display: flex; gap: 4mm; margin: 0 0 3.6mm; align-items: flex-end; }
  .fm-f { display: flex; align-items: flex-end; gap: 1.4mm; min-width: 0; }
  .fm-f b { white-space: nowrap; font-weight: 700; color: #334155; }
  .fm-f .ln { flex: 1; min-width: 6mm; border-bottom: 0.25mm dashed #64748b; min-height: 4.2mm; padding: 0 1mm; font-weight: 500; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fm-wl { border-bottom: 0.25mm dashed #cbd5e1; height: 8mm; }
  .fm-chk { display: flex; flex-wrap: wrap; gap: 1.6mm 4.5mm; align-items: center; margin: 0 0 2.6mm; }
  .fm-chk b { color: #334155; margin-right: 1mm; }
  .fm-chk i { display: inline-block; width: 3.4mm; height: 3.4mm; border: 0.3mm solid #475569; border-radius: 0.6mm; vertical-align: -0.6mm; margin-right: 1.4mm; }
  .fm-tbl { width: 100%; border-collapse: collapse; margin: 1mm 0 2mm; font-size: 8.8pt; }
  .fm-tbl th { background: #e2e8f0; text-align: left; font-weight: 700; padding: 2mm 2mm; border: 0.25mm solid #cbd5e1; vertical-align: middle; }
  .fm-tbl td { border: 0.25mm solid #cbd5e1; padding: 0 2mm; height: 6.4mm; vertical-align: middle; }
  .fm-tbl.tall td { height: 9.2mm; }
  .fm-tbl.rx td { height: 11mm; }
  .fm-teeth { border: 0.3mm solid #cbd5e1; border-radius: 1.2mm; padding: 3mm 0 2mm; text-align: center; background: #fafbfc; }
  .fm-teeth .t { font-size: 8pt; font-weight: 700; color: ${NAVY}; margin-bottom: 1.6mm; }
  .fm-teeth .r { display: flex; justify-content: center; gap: 1.3mm; margin-bottom: 1.3mm; }
  .fm-teeth .r span { width: 5.6mm; height: 8.2mm; border: 0.3mm solid #64748b; border-radius: 1mm; font-size: 6.6pt; font-weight: 700; color: #0369a1; padding-top: .6mm; }
  .fm-teeth .gap { width: 3.2mm; border: 0 !important; }
  .fm-teeth .k { font-size: 7.4pt; color: #64748b; margin-top: 1mm; }
  .fm-box { border: 0.4mm dashed #94a3b8; border-radius: 1mm; height: 80mm; display: grid; place-items: center; color: #94a3b8; }
  .fm-note { background: #f0fdf4; border: 0.3mm solid #bbf7d0; border-radius: 1.5mm; text-align: center; padding: 4mm; color: ${GREEN}; margin-top: 7mm; }
  .fm-foot { position: absolute; left: 18mm; right: 18mm; bottom: 10mm; border-top: 0.3mm solid #cbd5e1; padding-top: 2.6mm; display: flex; justify-content: space-between; font-size: 8pt; color: #64748b; }
  .fm-rx { font-size: 22pt; font-weight: 800; color: ${NAVY}; margin: 3mm 0 1mm; font-family: Georgia, serif; }
  .fm-sign { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 16mm; font-size: 8.6pt; color: #475569; }
  .fm-sign .d { text-align: center; min-width: 55mm; }
  .fm-sign .d .sl { border-top: 0.3mm solid #475569; margin-bottom: 1.4mm; }
  .fm-sign .d b { display: block; color: #1e293b; font-size: 9.6pt; }
  .fm-tot { margin-left: auto; width: 78mm; font-size: 9.4pt; }
  .fm-tot div { display: flex; justify-content: space-between; padding: 1.2mm 0; }
  .fm-tot .g { border-top: 0.4mm solid ${NAVY}; border-bottom: 0.4mm solid ${NAVY}; font-weight: 800; font-size: 11pt; color: ${NAVY}; }
  .fm-r { text-align: right; }
  .fm-sheet.a5 { width: 148mm; height: 210mm; padding: 9mm 11mm 0; font-size: 8.4pt; }
  .fm-sheet.a5 .fm-lh .nm { font-size: 13pt; } .fm-sheet.a5 .fm-lh img { width: 12mm; height: 12mm; }
  .fm-sheet.a5 .fm-foot { left: 11mm; right: 11mm; bottom: 7mm; }
  .fm-sheet.a5 .fm-tot { width: 64mm; }
  .fb-contact { display: flex; flex-wrap: wrap; gap: 1mm 4mm; font-size: 8pt; color: #475569; padding: 1.6mm 0 2.4mm; border-bottom: 0.25mm solid #cbd5e1; }
  .fb-contact b { color: #0f172a; }
  .fb-parties { display: grid; grid-template-columns: 1.15fr 1fr; gap: 3mm; margin: 3mm 0; }
  .fb-box { border: 0.25mm solid #cbd5e1; border-radius: 1.5mm; padding: 2.2mm 3mm; font-size: 8.8pt; line-height: 1.45; min-width: 0; }
  .fb-h { font-size: 7.4pt; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: .5px; }
  .fb-name { font-size: 10.6pt; font-weight: 800; color: #0f172a; overflow-wrap: anywhere; }
  .fb-addr { color: #475569; overflow-wrap: anywhere; }
  .fb-kv { border-collapse: collapse; width: 100%; } .fb-kv td { padding: 0.4mm 0; vertical-align: top; } .fb-kv td:first-child { color: #64748b; width: 40%; padding-right: 2mm; white-space: nowrap; }
  .fb-items th, .fb-items td { padding: 0 1.6mm; } .fb-items td { height: 7mm; }
  .fb-items .fb-n { width: 7mm; text-align: center; }
  .fb-bottom { display: flex; gap: 5mm; align-items: flex-start; margin-top: 1mm; }
  .fb-left { flex: 1; min-width: 0; }
  .fb-gst { font-size: 7.8pt; } .fb-gst th { padding: 1.2mm 1.4mm; } .fb-gst td { height: 5.4mm; padding: 0 1.4mm; }
  .fb-words { margin: 2mm 0 0; font-size: 8.6pt; } .fb-paid { margin: 1.2mm 0 0; font-size: 8.6pt; color: #334155; }
  .fm-bill .fm-tot { flex: none; }
  .fb-sign { display: flex; justify-content: space-between; align-items: flex-end; gap: 6mm; margin-top: 10mm; font-size: 8pt; color: #475569; }
  .fb-notes { line-height: 1.55; } .fb-thanks { margin-top: 1.5mm; font-weight: 700; color: ${GREEN}; }
  .fb-sign .d { text-align: center; min-width: 55mm; position: relative; }
  .fb-sign .d .sl { border-top: 0.3mm solid #475569; margin: 12mm 0 1.4mm; } .fb-sign .d .fb-stamp + .sl { margin-top: 3mm; }
  .fb-sign .d b { color: #1e293b; font-size: 9.4pt; }
  .fb-for { font-size: 8.4pt; font-weight: 700; color: #1e293b; }
  .fb-stamp { display: inline-block; margin: 2.5mm 0 0; transform: rotate(-6deg); border: 0.6mm solid ${GREEN}; color: ${GREEN}; font-weight: 800; letter-spacing: 2px; padding: 0.6mm 4mm; border-radius: 1mm; font-size: 11pt; opacity: .85; }
  .fb-stamp.void { border-color: #b91c1c; color: #b91c1c; }
  .fm-sheet.a5.fm-bill { padding-top: 8mm; }
  .fm-sheet.a5 .fb-contact { font-size: 7pt; }
  .fm-sheet.a5 .fb-box { font-size: 7.8pt; padding: 1.6mm 2.2mm; } .fm-sheet.a5 .fb-name { font-size: 9.4pt; }
  .fm-sheet.a5 .fb-items { font-size: 7.6pt; } .fm-sheet.a5 .fb-items th { padding: 1.2mm 1.2mm; } .fm-sheet.a5 .fb-items td { height: 6mm; padding: 0 1.2mm; }
  .fm-sheet.a5 .fb-gst { font-size: 6.8pt; }
  .fm-sheet.a5 .fb-bottom { flex-direction: column; gap: 2mm; } .fm-sheet.a5 .fb-bottom .fm-tot { margin-left: auto; width: 62mm; font-size: 8.4pt; } .fm-sheet.a5 .fb-left { width: 100%; }
  .fm-sheet.a5 .fb-sign { margin-top: 5mm; font-size: 7pt; } .fm-sheet.a5 .fb-sign .d { min-width: 44mm; } .fm-sheet.a5 .fb-sign .d .sl { margin-top: 9mm; } .fm-sheet.a5 .fb-sign .d .fb-stamp + .sl { margin-top: 2mm; } .fm-sheet.a5 .fb-stamp { font-size: 9pt; margin-top: 1.5mm; }
  .bl { font-family: Arial, "Helvetica Neue", sans-serif; color: #111; padding-top: 12mm; }
  .bl-head { display: grid; grid-template-columns: 32mm 1fr; border: 0.35mm solid #111; }
  .bl-logo { border-right: 0.35mm solid #111; display: grid; place-items: center; padding: 3mm; }
  .bl-logo img { width: 22mm; height: 22mm; object-fit: contain; }
  .bl-org { text-align: center; padding: 3.5mm 4mm 3mm; }
  .bl-org .nm { font-size: 20pt; font-weight: 800; color: ${NAVY}; letter-spacing: .3px; line-height: 1.1; }
  .bl-org .sub { font-size: 8.6pt; font-weight: 700; color: ${GREEN}; letter-spacing: 1.4px; margin: 1mm 0 1.6mm; }
  .bl-org .ln { font-size: 8.8pt; line-height: 1.5; color: #222; }
  .bl-title { text-align: center; font-size: 16pt; font-weight: 800; letter-spacing: 1px; margin: 4mm 0 3mm; }
  .bl-title small { display: block; font-size: 9pt; color: #b91c1c; letter-spacing: 2px; margin-top: 1mm; }
  .bl-info { display: grid; grid-template-columns: 1fr 1fr; border: 0.35mm solid #111; font-size: 9pt; line-height: 1.45; }
  .bl-info > div { padding: 2.4mm 4mm; min-width: 0; overflow-wrap: anywhere; }
  .bl-info > div + div { border-left: 0.35mm solid #111; }
  .bl-h { font-weight: 800; font-size: 9pt; letter-spacing: .3px; margin-bottom: 1.2mm; }
  .bl-pname { font-size: 12pt; font-weight: 700; margin-bottom: 0.6mm; line-height: 1.25; }
  .bl-info b { font-weight: 700; }
  .bl-sec { border-top: 0.3mm dashed #333; border-bottom: 0.3mm dashed #333; text-align: center; font-weight: 800; font-size: 13pt; letter-spacing: .5px; padding: 1.6mm 0; margin: 4mm 0 0; }
  .bl-items { width: 100%; border-collapse: collapse; font-size: 9.2pt; }
  .bl-items th { text-align: left; font-weight: 700; padding: 2mm 2mm 1.6mm; border-bottom: 0.3mm dashed #333; }
  .bl-items td { padding: 1.5mm 2mm; vertical-align: top; line-height: 1.25; }
  .bl-items tbody tr:last-child td { padding-bottom: 2.6mm; border-bottom: 0.3mm dashed #333; }
  .bl-items .r { text-align: right; white-space: nowrap; } .bl-items .n { width: 9mm; }
  .bl-bottom { display: grid; grid-template-columns: 1fr 78mm; gap: 8mm; margin-top: 2mm; align-items: start; }
  .bl-tot { font-size: 9.6pt; }
  .bl-tot > div { display: flex; justify-content: space-between; gap: 3mm; padding: 0.5mm 0; }
  .bl-tot .sep { border-top: 0.3mm dashed #333; margin-top: 1mm; padding-top: 2mm; }
  .bl-tot .grand { font-size: 14pt; font-weight: 800; }
  .bl-tot .bold { font-weight: 700; }
  .bl-pay { font-size: 8.6pt; }
  .bl-pay .bl-h { margin: 1mm 0 1mm; }
  .bl-pay table { width: 100%; border-collapse: collapse; }
  .bl-pay th { text-align: left; font-weight: 700; border-bottom: 0.3mm dashed #333; padding: 1.2mm 1.5mm; }
  .bl-pay td { padding: 1.2mm 1.5mm; } .bl-pay .r { text-align: right; }
  .bl-words { margin: 4mm 0 0; font-size: 9.4pt; line-height: 1.45; }
  .bl-words b { display: block; }
  .bl-foot { border-top: 0.35mm solid #111; margin-top: 4mm; padding-top: 2.4mm; font-size: 8.8pt; line-height: 1.5; display: flex; justify-content: space-between; gap: 6mm; align-items: flex-end; }
  .bl-foot .thanks { font-weight: 700; color: ${GREEN}; }
  .bl .fb-stamp { margin: 0 4mm 1mm 0; }
  .fm-sheet.a5.bl { padding-top: 8mm; font-size: 7.8pt; }
  .fm-sheet.a5 .bl-head { grid-template-columns: 22mm 1fr; } .fm-sheet.a5 .bl-logo { padding: 2mm; } .fm-sheet.a5 .bl-logo img { width: 15mm; height: 15mm; }
  .fm-sheet.a5 .bl-org { padding: 2.4mm 3mm 2mm; } .fm-sheet.a5 .bl-org .nm { font-size: 13.5pt; } .fm-sheet.a5 .bl-org .sub { font-size: 6.6pt; margin: .6mm 0 1mm; } .fm-sheet.a5 .bl-org .ln { font-size: 7pt; }
  .fm-sheet.a5 .bl-title { font-size: 12.5pt; margin: 3.5mm 0 3mm; }
  .fm-sheet.a5 .bl-info { font-size: 7.4pt; line-height: 1.5; } .fm-sheet.a5 .bl-info > div { padding: 2mm 2.6mm; } .fm-sheet.a5 .bl-h { font-size: 7.4pt; } .fm-sheet.a5 .bl-pname { font-size: 9.6pt; }
  .fm-sheet.a5 .bl-sec { font-size: 9.6pt; padding: 1.4mm 0; margin-top: 3.5mm; }
  .fm-sheet.a5 .bl-items { font-size: 7.4pt; } .fm-sheet.a5 .bl-items th { padding: 1.8mm 1.2mm 1.4mm; } .fm-sheet.a5 .bl-items td { padding: 1.5mm 1.2mm; } .fm-sheet.a5 .bl-items .n { width: 6mm; }
  .fm-sheet.a5 .bl-bottom { grid-template-columns: 1fr 56mm; gap: 4mm; }
  .fm-sheet.a5 .bl-tot { font-size: 7.6pt; } .fm-sheet.a5 .bl-tot .grand { font-size: 11pt; }
  .fm-sheet.a5 .bl-pay { font-size: 6.9pt; } .fm-sheet.a5 .bl-pay th, .fm-sheet.a5 .bl-pay td { padding: 0.8mm 1mm; }
  .fm-sheet.a5 .bl-words { font-size: 7.6pt; margin-top: 4mm; } .fm-sheet.a5 .bl-foot { font-size: 7pt; margin-top: 4mm; padding-top: 2mm; }
  .fm-sheet.a5 .bl .fb-stamp, .fm-sheet.a5.bl .fb-stamp { font-size: 9pt; }
  .bl-items { table-layout: fixed; }
  .bl-items .c-n { width: 10mm; } .bl-items .c-tooth { width: 16mm; } .bl-items .c-sac { width: 19mm; } .bl-items .c-qty { width: 12mm; }
  .bl-items .c-rate { width: 27mm; } .bl-items .c-gst { width: 15mm; } .bl-items .c-amt { width: 31mm; }
  .bl-items td.d { overflow-wrap: anywhere; }
  .bl-items th.r, .bl-items td.r { text-align: right; }
  .bl-cont { display: flex; justify-content: space-between; align-items: baseline; gap: 4mm; border-bottom: 0.35mm solid #111; padding-bottom: 2mm; margin-bottom: 3mm; font-size: 8.8pt; }
  .bl-cont b { color: ${NAVY}; } .bl-cont .nw { white-space: nowrap; } .bl-cont span { text-align: right; }
  .bl-more { text-align: right; font-size: 8.6pt; font-style: italic; color: #444; margin-top: 2mm; }
  .bl-pg { position: absolute; left: 18mm; right: 18mm; bottom: 9mm; display: flex; justify-content: space-between; font-size: 8pt; color: #555; border-top: 0.25mm solid #bbb; padding-top: 1.6mm; }
  .fm-sheet.a5 .bl-pg { left: 11mm; right: 11mm; bottom: 6mm; font-size: 6.6pt; }
  .fm-sheet.a5 .bl-cont, .fm-sheet.a5 .bl-more { font-size: 7pt; }
  .fm-sheet.a5 .bl-items .c-n { width: 6mm; } .fm-sheet.a5 .bl-items .c-tooth { width: 11mm; } .fm-sheet.a5 .bl-items .c-sac { width: 13mm; } .fm-sheet.a5 .bl-items .c-qty { width: 8mm; }
  .fm-sheet.a5 .bl-items .c-rate { width: 19mm; } .fm-sheet.a5 .bl-items .c-gst { width: 11mm; } .fm-sheet.a5 .bl-items .c-amt { width: 21mm; }
  .fm-thermal { width: 72mm; margin: 0 auto; background: #fff; color: #000; padding: 3mm; font-family: "Courier New", ui-monospace, monospace; font-size: 11.5px; line-height: 1.35; box-shadow: 0 1px 6px rgba(0,0,0,.15); }
  .fm-thermal hr { border: 0; border-top: 1px dashed #000; margin: 5px 0; }
  .fm-thermal table { width: 100%; border-collapse: collapse; } .fm-thermal td { padding: 1px 0; vertical-align: top; }
  .fm-thermal .c { text-align: center; } .fm-thermal .r { text-align: right; } .fm-thermal .b td { font-weight: 700; }
  .fm-toolbar { position: sticky; top: 0; z-index: 2; display: flex; gap: 8px; justify-content: center; align-items: center; flex-wrap: wrap; padding: 10px; background: var(--ivory); border-bottom: 1px solid var(--line); }
  @media print {
    .fm-toolbar { display: none !important; }
    .fm-wrap { background: #fff; padding: 0; min-height: 0; }
    .fm-sheet { margin: 0; box-shadow: none; page-break-after: always; break-after: page; }
    .fm-sheet:last-child { page-break-after: auto; break-after: auto; }
    .fm-thermal { box-shadow: none; width: auto; }
  }
`;

const LETTERHEAD = { name: "DR. C. MARUDHAMANI", sub: "DENTAL CLINIC & IMPLANT CENTRE", short: "DR. C. MARUDHAMANI DENTAL CLINIC" };

/** Toolbar + styles + auto-print; children are the sheets. */
function FormShell({ title, children, onPrinted, extra, pageSize = "A4" }: { title: string; children: ReactNode; onPrinted: () => void; extra?: ReactNode; pageSize?: "A4" | "A5" | "80mm" }) {
  const [sp] = useSearchParams();
  const started = useRef(false);
  const print = () => { onPrinted(); window.print(); };
  useEffect(() => {
    document.title = title;
    if (sp.get("auto") === "1" && !started.current) { started.current = true; setTimeout(print, 500); }
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = pageSize === "80mm" ? "@page { size: 80mm auto; margin: 3mm; }" : pageSize === "A5" ? "@page { size: A5; margin: 0; }" : "";
  return (
    <>
      <style>{FORM_CSS + page}</style>
      <div className="fm-toolbar">
        <Button data-enter-submit variant="primary" icon={<Printer />} onClick={print}>Print</Button>
        <Button onClick={closePrintPage}>Close</Button>
        {extra}
        <span className="small muted">In the print dialog choose paper size {pageSize}, margins "None", scale 100%.</span>
      </div>
      <div className="fm-wrap">{children}</div>
    </>
  );
}

function Foot({ page, total, long }: { page: number; total: number; long?: boolean }) {
  const { clinic } = useAuth();
  return (
    <div className="fm-foot">
      <span>{long ? `${clinic.address} | Cell: ${clinic.phone}` : `${clinic.name} | Phone: ${clinic.phone}`}</span>
      {total > 1 && <span>Page {page} of {total}</span>}
    </div>
  );
}
function Letterhead({ badge, note }: { badge: string; note?: string }) {
  return (
    <div className="fm-lh">
      <img src="/clinic-logo.png" alt="" />
      <div><div className="nm">{LETTERHEAD.name}</div><div className="sub">{LETTERHEAD.sub}</div></div>
      <div className="fm-badge"><b>{badge}</b>{note && <span>{note}</span>}</div>
    </div>
  );
}
const Head = ({ title }: { title: string }) => <div className="fm-hd"><span className="nm">{LETTERHEAD.short}</span><span className="tt">{title}</span></div>;
const Bar = ({ children }: { children: ReactNode }) => <div className="fm-bar">{children}</div>;
const Sub = ({ children }: { children: ReactNode }) => <div className="fm-sub">{children}</div>;
const F = ({ label, value, w }: { label: string; value?: ReactNode; w?: string }) => <span className="fm-f" style={{ flex: w ?? 1 }}><b>{label}:</b><span className="ln">{value}</span></span>;
const Row = ({ children }: { children: ReactNode }) => <div className="fm-row">{children}</div>;
const Lines = ({ n }: { n: number }) => <>{Array.from({ length: n }, (_, i) => <div className="fm-wl" key={i} />)}</>;
const Chk = ({ label, items }: { label?: string; items: string[] }) => <div className="fm-chk">{label && <b>{label}:</b>}{items.map((x) => <span key={x}><i />{x}</span>)}</div>;
function Grid({ cols, rows, widths, cls, first }: { cols: string[]; rows: number; widths?: string[]; cls?: string; first?: (string | number)[] }) {
  return (
    <table className={`fm-tbl ${cls ?? ""}`}>
      <colgroup>{cols.map((c, i) => <col key={c} style={{ width: widths?.[i] }} />)}</colgroup>
      <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{Array.from({ length: rows }, (_, r) => <tr key={r}>{cols.map((c, ci) => <td key={c}>{ci === 0 && first ? first[r] ?? "" : ""}</td>)}</tr>)}</tbody>
    </table>
  );
}
function Teeth() {
  const up = [[18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28]];
  const lo = [[48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38]];
  const R = ({ q }: { q: number[][] }) => <div className="r">{q[0].map((t) => <span key={t}>{t}</span>)}<span className="gap" />{q[1].map((t) => <span key={t}>{t}</span>)}</div>;
  return <div className="fm-teeth"><div className="t">PERMANENT DENTITION</div><R q={up} /><R q={lo} /><div className="k">Key: C - Caries, RCT - Root Canal Done, M - Missing, F - Filled, Imp - Impacted</div></div>;
}

interface PatientRow { id: string; patient_no: string; name: string; dob: string | null; age_years: number | null; gender: string; mobile: string; address: string; city: string; emergency_name: string; emergency_phone: string; blood_group: string }
const ageText = (p: PatientRow) => ageOf(p as any).replace(/^—$/, "");

// ─────────── Case sheet (10 pages) ───────────
export const CASE_PAGES = [
  "Registration & history", "Examination & diagnosis", "Radiology & investigations", "Treatment plan & consent", "Endodontic (RCT) record",
  "Periodontics & surgery", "Prosthodontics & implants", "Clinical progress notes", "Prescription sheet", "Payment & appointment record",
];
export function CaseSheetPrint() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const q = useApi<{ patient: PatientRow }>(`/api/patients/${id}`);
  const wanted = (sp.get("pages") ?? "").split(",").map(Number).filter((n) => n >= 1 && n <= 10);
  const pages = wanted.length ? wanted : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  return (
    <Async q={q}>{({ patient: p }) => {
      const T = 10;
      const all: Record<number, ReactNode> = {
        1: <>
          <Letterhead badge="PATIENT CASE FILE" note="Confidential Medical Record" />
          <Bar>1. PATIENT PERSONAL REGISTRATION</Bar>
          <Row><F label="Full Name" value={p.name} w="2.6" /><F label="OPD Reg No" value={p.patient_no} /></Row>
          <Row><F label="Date of Birth" value={p.dob ? fmtDate(p.dob) : ""} /><F label="Age" value={ageText(p)} w=".7" /><F label="Gender" value={genderLabel(p.gender)} /><F label="Blood Group" value={p.blood_group} /></Row>
          <Row><F label="Occupation" /><F label="Aadhaar / ID No" /></Row>
          <Row><F label="Residential Address" value={[p.address, p.city].filter(Boolean).join(", ")} /></Row>
          <Row><F label="Primary Contact No" value={p.mobile} /><F label="Emergency Contact Person & No" value={[p.emergency_name, p.emergency_phone].filter(Boolean).join(" · ")} /></Row>
          <Bar>2. PRIMARY CLINICAL VITALS & BASELINE METRICS</Bar>
          <Row><F label="Blood Pressure" /><F label="Pulse Rate" /><F label="SpO2 Level" /><F label="Random Blood Sugar" /></Row>
          <Bar>3. CHIEF COMPLAINT (IN PATIENT'S OWN WORDS)</Bar>
          <Lines n={3} />
          <Bar>4. HISTORY OF PRESENTING ILLNESS (HPI)</Bar>
          <Row><F label="Onset" /><F label="Duration" /><F label="Location" /><F label="Severity (1-10)" /></Row>
          <Chk label="Pain Character" items={["Sharp", "Dull/Aching", "Throbbing", "Intermittent", "Continuous", "Radiating"]} />
          <Chk label="Aggravating Factors" items={["Hot", "Cold", "Sweets", "Mastication", "Night Pain"]} />
          <Bar>5. PAST MEDICAL & SYSTEMIC HISTORY</Bar>
          <Chk items={["Hypertension", "Diabetes Mellitus", "Asthma / Respiratory", "Cardiac Illness", "Bleeding Disorders"]} />
          <Chk items={["Hepatitis / Liver", "Epilepsy", "Pregnancy / Lactation", "Drug Allergies (Penicillin/LA)"]} />
          <Lines n={1} />
          <Bar>6. PAST DENTAL HISTORY</Bar>
          <Lines n={2} />
          <Foot page={1} total={T} long />
        </>,
        2: <>
          <Head title="EXAMINATION & DIAGNOSIS SHEET" />
          <Bar>7. EXTRAORAL EXAMINATION</Bar>
          <Row><F label="Facial Symmetry" /><F label="TMJ (Clicking/Tenderness)" /></Row>
          <Row><F label="Lymph Nodes (Submandibular/Cervical)" /><F label="Lips & Soft Tissue Profile" /></Row>
          <Bar>8. INTRAORAL EXAMINATION - SOFT TISSUE</Bar>
          <Row><F label="Labial & Buccal Mucosa" /><F label="Gingival Status" /><F label="Hard & Soft Palate" /></Row>
          <Row><F label="Tongue & Floor of Mouth" /><F label="Tonsils & Pharynx" /><F label="Calculus / Stains Grade" /></Row>
          <Bar>9. HARD TISSUE EXAMINATION & TEETH CHARTING (FDI SYSTEM)</Bar>
          <Teeth />
          <Bar>10. DIAGNOSTIC FINDINGS & SUMMARY</Bar>
          <Sub>TEETH PRESENT / MISSING STATUS</Sub><Lines n={1} />
          <Sub>PROVISIONAL DIAGNOSIS</Sub><Lines n={2} />
          <Sub>FINAL CONFIRMED DIAGNOSIS</Sub><Lines n={2} />
          <Foot page={2} total={T} />
        </>,
        3: <>
          <Head title="RADIOLOGY & INVESTIGATIONS" />
          <Bar>11. RADIOGRAPHIC ASSESSMENT LOG (IOPA / OPG / CBCT)</Bar>
          <Grid cols={["Date", "Type (IOPA/OPG)", "Tooth Region", "Radiographic Findings (Bone loss, Periapical, Cavity)", "Sign"]} widths={["10%", "15%", "15%", "45%", "15%"]} rows={5} />
          <Bar>12. SPECIAL DIAGNOSTIC TESTS</Bar>
          <Row><F label="Pulp Vitality Test (Thermal/Electric)" /><F label="Percussion Sensitivity Test" /></Row>
          <Row><F label="Periodontal Pocket Probing Depth" /><F label="Blood Investigation (HbA1c/BT/CT)" /></Row>
          <Bar>13. RADIOGRAPHIC MOUNT & SKETCH SPACE</Bar>
          <div className="fm-box">[ Attach X-Ray Prints or Draw Radiographic Observations Here ]</div>
          <Foot page={3} total={T} />
        </>,
        4: <>
          <Head title="MASTER TREATMENT PLAN" />
          <Bar>14. PHASED DENTAL TREATMENT STRATEGY</Bar>
          <Sub>PHASE I: EMERGENCY & SYMPTOMATIC RELIEF</Sub><Lines n={2} />
          <Sub>PHASE II: PREVENTIVE & PERIODONTAL THERAPY</Sub><Lines n={2} />
          <Sub>PHASE III: RESTORATIVE / ENDODONTIC / SURGICAL INTERVENTION</Sub><Lines n={3} />
          <Sub>PHASE IV: PROSTHODONTIC & AESTHETIC REHABILITATION</Sub><Lines n={2} />
          <Sub>PHASE V: MAINTENANCE & RECALL SCHEDULE</Sub><Lines n={1} />
          <Bar>15. PATIENT DISCUSSION & INFORMED CONSENT SIGNATURE</Bar>
          <p style={{ margin: "0 0 6mm", fontSize: "8.6pt", color: "#475569" }}>All treatment options, risks, benefits, and alternative procedure options have been explained thoroughly to me in my native language. I consent to proceed with the planned treatment.</p>
          <Row><F label="Patient / Guardian Signature" /><F label="Attending Dentist Signature" /></Row>
          <Foot page={4} total={T} />
        </>,
        5: <>
          <Head title="ENDODONTIC RECORD SHEET" />
          <Bar>16. ROOT CANAL TREATMENT (RCT) DETAILED LOG</Bar>
          <Row><F label="Tooth Number" /><F label="Diagnosis" /><F label="Anaesthesia Used" /></Row>
          <Sub>CANAL WORKING LENGTH & OBTURATION TABLE</Sub>
          <Grid cols={["Canal Name", "Reference Point", "Working Length (mm)", "MAF Size", "Obturation Master Cone", "Sealer Used"]} widths={["18%", "16%", "20%", "10%", "22%", "14%"]} rows={4} cls="tall" first={["Mesio-Buccal (MB)", "Disto-Buccal (DB)", "Palatal / Distal", "Extra Canal (MB2)"]} />
          <Bar>17. SITTING-BY-SITTING CLINICAL PROGRESS</Bar>
          <Grid cols={["Date", "Procedure Done (Access Opening/BMP/Obturation)", "Intracanal Medicament", "Doctor Sign"]} widths={["12%", "55%", "20%", "13%"]} rows={6} />
          <Foot page={5} total={T} />
        </>,
        6: <>
          <Head title="PERIODONTICS & SURGERY" />
          <Bar>18. PERIODONTAL STATUS & SCALING LOG</Bar>
          <Chk label="Gingival Color" items={["Coral Pink", "Erythematous", "Cyanotic"]} />
          <Chk label="Bleeding on Probing" items={["Absent", "Generalized", "Localized"]} />
          <Bar>19. MINOR ORAL SURGERY & EXTRACTION NOTE</Bar>
          <Row><F label="Tooth Indicated for Extraction" w=".8" /><F label="Reason for Surgical Procedure" w="1.6" /></Row>
          <Row><F label="Type of Local Anaesthesia" /><F label="Hemostasis Achieved" /></Row>
          <Row><F label="Suture Material & Technique" /></Row>
          <Sub>SURGICAL NOTES & COMPLICATIONS (IF ANY)</Sub><Lines n={3} />
          <Sub>POST-OPERATIVE INSTRUCTION CHECKLIST DELIVERED</Sub>
          <Chk items={["Bite on gauze for 45 mins", "Cold compress applied", "No spitting / warm saline gargle after 24 hrs"]} />
          <Foot page={6} total={T} />
        </>,
        7: <>
          <Head title="PROSTHODONTICS & IMPLANTS" />
          <Bar>20. CROWN & BRIDGE (FIXED PROSTHODONTICS) WORK LOG</Bar>
          <Grid cols={["Tooth No", "Restoration Type (PFM/Zirconia/Metal)", "Shade Selected", "Impression Date", "Trial Date", "Final Cementation Date"]} widths={["9%", "31%", "14%", "15%", "11%", "20%"]} rows={3} />
          <Bar>21. DENTAL IMPLANT SURGICAL RECORD</Bar>
          <Row><F label="Implant System/Brand" /><F label="Site/Tooth Position" /><F label="Implant Size (Dia x Length)" /></Row>
          <Row><F label="Primary Stability (Ncm)" /><F label="Bone Grafting / Sinus Lift" /></Row>
          <Bar>22. DENTAL LABORATORY COMMUNICATION NOTE</Bar>
          <Lines n={3} />
          <Foot page={7} total={T} />
        </>,
        8: <>
          <Head title="CLINICAL PROGRESS NOTES" />
          <Bar>23. LONGITUDINAL TREATMENT LOG</Bar>
          <Grid cols={["Date", "Clinical Notes, Procedures Performed & Tooth Numbers", "Next Visit Plan", "Doctor Sign"]} widths={["12%", "60%", "15%", "13%"]} rows={8} cls="tall" />
          <Foot page={8} total={T} />
        </>,
        9: <RxBody p={p} date="" doctor={null} page={{ n: 9, total: T }} inFile />,
        10: <>
          <Head title="PAYMENT & APPOINTMENT RECORD" />
          <Bar>25. FINANCIAL LEDGER & TREATMENT PAYMENTS</Bar>
          <Grid cols={["Date", "Treatment Procedure Rendered", "Total Fee (₹)", "Amount Paid", "Balance", "Receipt No"]} widths={["12%", "38%", "15%", "15%", "10%", "10%"]} rows={6} />
          <Bar>26. NEXT APPOINTMENT RECALL TRACKER</Bar>
          <Grid cols={["Scheduled Date", "Scheduled Time", "Purpose of Next Visit", "Confirmation Status"]} widths={["22%", "22%", "29%", "27%"]} rows={3} />
          <ClinicNote />
          <Foot page={10} total={T} long />
        </>,
      };
      return (
        <FormShell title={`Case sheet ${p.patient_no}`} onPrinted={() => logPrint({ docType: "case_sheet", docId: p.id, docLabel: `Case sheet ${p.patient_no} – ${p.name}`, paper: "A4" })}>
          {pages.map((n) => <div className="fm-sheet" key={n}>{all[n]}</div>)}
        </FormShell>
      );
    }}</Async>
  );
}
function ClinicNote() {
  const { clinic } = useAuth();
  return <div className="fm-note"><b style={{ display: "block", fontSize: "10pt" }}>{LETTERHEAD.short}</b><div style={{ margin: "1mm 0" }}>{clinic.address}</div><b>Appointments & Emergency Contact: {clinic.phone}</b></div>;
}

// ─────────── Prescription (handwritten) ───────────
function RxBody({ p, date, doctor, page, inFile }: { p: PatientRow; date: string; doctor: { name: string; qualification: string } | null; page: { n: number; total: number }; inFile?: boolean }) {
  const { clinic } = useAuth();
  return (
    <>
      {inFile ? <Head title="PRESCRIPTION SHEET" /> : <>
        <Letterhead badge="PRESCRIPTION" note={doctor ? `${doctor.name}, ${doctor.qualification}` : undefined} />
        <div className="fb-contact">
          <span>{clinic.address}</span><span>Ph: {clinic.phone}</span>
          {clinic.gstin && <span><b>GSTIN: {clinic.gstin}</b></span>}
        </div>
      </>}
      <div style={{ height: inFile ? "4mm" : "3mm" }} />
      <Row><F label="Patient Name" value={p.name} w="2.2" /><F label="Age" value={ageText(p)} w=".6" /><F label="Date" value={date ? fmtDate(date) : ""} /></Row>
      {!inFile && <Row><F label="OPD Reg No" value={p.patient_no} /><F label="Gender" value={genderLabel(p.gender)} w=".7" /><F label="Mobile" value={p.mobile} /></Row>}
      <div className="fm-rx">Rx</div>
      <Grid cols={["S.No", "Medicine Name & Dosage (Tablet / Gel / Mouthwash)", "Frequency (M-A-N)", "Duration", "Instruction"]} widths={["6%", "44%", "18%", "13%", "19%"]} rows={inFile ? 5 : 7} cls="rx" first={[1, 2, 3, 4, 5, 6, 7]} />
      <Bar>{inFile ? "24. " : ""}SPECIAL DIETARY & ORAL HYGIENE INSTRUCTIONS</Bar>
      <Lines n={3} />
      <div className="fm-sign">
        <span>Substitute Allowed / Generic Brand Compliant</span>
        <div className="d"><div className="sl" /><b>{doctor?.name ?? "Dr. C. Marudhamani"}</b>{doctor ? doctor.qualification : "Reg. Dental Surgeon"}</div>
      </div>
      <Foot page={page.n} total={page.total} long={!inFile} />
    </>
  );
}
export function PrescriptionPrint() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const q = useApi<{ patient: PatientRow }>(`/api/patients/${id}`);
  const doctors = useDoctors();
  const date = sp.get("date") || istToday();
  const doc = doctors.find((d) => d.id === sp.get("doctor")) ?? null;
  return (
    <Async q={q}>{({ patient: p }) => (
      <FormShell title={`Prescription ${p.patient_no}`} onPrinted={() => logPrint({ docType: "prescription", docId: p.id, docLabel: `Prescription ${p.patient_no} – ${p.name}${doc ? ` – ${doc.name}` : ""}`, paper: "A4" })}>
        <div className="fm-sheet"><RxBody p={p} date={date} doctor={doc ? { name: doc.name, qualification: doc.qualification } : null} page={{ n: 1, total: 1 }} /></div>
      </FormShell>
    )}</Async>
  );
}

// ─────────── Bill / receipt / GST tax invoice ───────────
type Paper = "A4" | "A5" | "80mm";
const STATE_NAMES: Record<string, string> = { "33": "Tamil Nadu", "32": "Kerala", "29": "Karnataka", "34": "Puducherry", "37": "Andhra Pradesh", "36": "Telangana" };
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;
const amt = (p: number) => inr(p).replace("₹", "");

/** Everything the bill shows, derived once from the stored invoice (never from current settings, so reprints match the original). */
function billView(inv: any, items: any[], payments: any[]) {
  const inclusive = !!inv.tax_inclusive;
  const rows = items.map((it: any) => {
    const net = it.line_total_paise - (it.discount_share_paise ?? 0);
    const taxable = inclusive ? net - it.tax_paise : net;
    return { ...it, taxable, value: taxable + it.tax_paise };
  });
  // A bill made while GST was switched on carries a SAC code; such bills always show the GST columns, even when every item is exempt.
  const hasGst = inv.tax_paise > 0 || !!inv.sac_code;
  const gstin = String(inv.seller_gstin ?? "");
  const kind: "tax" | "supply" | "plain" = gstin ? (inv.tax_paise > 0 ? "tax" : "supply") : "plain";
  const title = "BILL / RECEIPT";
  const byRate = new Map<number, { taxable: number; tax: number }>();
  for (const r of rows) { const g = byRate.get(r.tax_bp) ?? { taxable: 0, tax: 0 }; g.taxable += r.taxable; g.tax += r.tax_paise; byRate.set(r.tax_bp, g); }
  const summary = [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([bp, g]) => ({ bp, ...g, ...splitGst(g.tax) }));
  const gst = splitGst(inv.tax_paise);
  const taxableTotal = rows.reduce((a, r) => a + r.taxable, 0);
  const methods: Record<string, number> = {};
  for (const pay of payments) for (const l of pay.lines ?? []) methods[l.method] = (methods[l.method] ?? 0) + l.amount_paise;
  const paid = Math.max(0, inv.paid_paise);
  const bal = inv.status === "void" ? 0 : Math.max(0, inv.balance_paise);
  const receipts = payments.map((p: any) => p.receipt_no).filter(Boolean);
  const lastPaidAt = payments.length ? payments[payments.length - 1].received_at : null;
  const state = gstin.slice(0, 2);
  const place = state ? `${STATE_NAMES[state] ?? "State"} (${state})` : "";
  return { rows, hasGst, kind, title, summary, gst, taxableTotal, methods, paid, bal, receipts, lastPaidAt, place, gstin, inclusive, showTooth: rows.some((r) => r.tooth) };
}

export function BillPrint() {
  const { id = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const { clinic } = useAuth();
  const q = useApi<{ invoice: any; items: any[]; payments: any[]; patient: any }>(`/api/invoices/${id}`);
  const st = useApi<{ settings: { billing?: { receiptFooter?: string } } }>("/api/settings");
  const thanks = st.data?.settings.billing?.receiptFooter || "Thank you. Wishing you healthy smiles!";
  const [paper, setPaperState] = useState<Paper>(() => (sp.get("paper") as Paper) || (localStorage.getItem("billPaper") as Paper) || "A5");
  const setPaper = (p: Paper) => { setPaperState(p); localStorage.setItem("billPaper", p); const n = new URLSearchParams(sp); n.set("paper", p); n.delete("auto"); setSp(n, { replace: true }); };
  return (
    <Async q={q}>{({ invoice: inv, items, payments, patient: p }) => {
      const v = billView(inv, items, payments);
      const void_ = inv.status === "void";
      const extra = <Segmented label="Paper" value={paper} onChange={setPaper} options={[{ value: "A4", label: "A4" }, { value: "A5", label: "A5" }, { value: "80mm", label: "80 mm receipt" }]} />;
      const log = () => logPrint({ docType: "invoice", docId: inv.id, docLabel: `Bill ${inv.invoice_no} – ${p.name}`, paper });
      const methodText = Object.entries(v.methods).map(([m, a]) => `${PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m}${Object.keys(v.methods).length > 1 ? ` ${inr(a)}` : ""}`).join(" + ");

      if (paper === "80mm") return (
        <FormShell title={`Bill ${inv.invoice_no}`} onPrinted={log} extra={extra} pageSize="80mm">
          <div className="fm-thermal">
            <div className="c"><b style={{ fontSize: 13 }}>{clinic.name}</b><div>{LETTERHEAD.sub}</div><div>{clinic.address}</div><div>Ph: {clinic.phone}</div>{v.gstin && <div>GSTIN: {v.gstin}</div>}</div>
            <hr /><div className="c"><b>{v.title}{void_ ? " – CANCELLED" : ""}</b></div>
            <table><tbody>
              <tr><td>Bill No</td><td className="r"><b>{inv.invoice_no}</b></td></tr>
              <tr><td>Date</td><td className="r">{fmtDateTime(inv.created_at)}</td></tr>
              <tr><td>Patient</td><td className="r">{p.name}</td></tr>
              <tr><td>OPD No</td><td className="r">{p.patient_no}</td></tr>
              {inv.doctor_name && <tr><td>Doctor</td><td className="r">{inv.doctor_name}</td></tr>}
            </tbody></table>
            <hr />
            <table><tbody>{v.rows.map((it: any) => (
              <Fragment key={it.id}>
                <tr><td colSpan={2}>{it.description}{it.tooth ? ` (${it.tooth})` : ""}</td></tr>
                <tr><td>&nbsp; {it.qty} x {amt(it.unit_price_paise)}{v.hasGst ? ` · ${it.tax_bp ? `GST ${pct(it.tax_bp)}` : "Exempt"}` : ""}</td><td className="r">{amt(it.value)}</td></tr>
              </Fragment>
            ))}</tbody></table>
            <hr />
            <table><tbody>
              {inv.discount_paise > 0 && <tr><td>Discount</td><td className="r">-{inr(inv.discount_paise)}</td></tr>}
              {v.hasGst && <>
                <tr><td>Taxable value</td><td className="r">{inr(v.taxableTotal)}</td></tr>
                <tr><td>CGST</td><td className="r">{inr(v.gst.cgst)}</td></tr>
                <tr><td>SGST</td><td className="r">{inr(v.gst.sgst)}</td></tr>
              </>}
              <tr className="b"><td style={{ fontSize: 13 }}>BILL AMOUNT</td><td className="r" style={{ fontSize: 13 }}>{inr(inv.total_paise)}</td></tr>
              {v.paid > 0 && <tr><td>Paid ({methodText})</td><td className="r">{inr(v.paid)}</td></tr>}
              {v.bal > 0 && <tr className="b"><td>Balance</td><td className="r">{inr(v.bal)}</td></tr>}
            </tbody></table>
            <div style={{ marginTop: 4 }}>{v.paid > 0 && !void_ ? `Received with thanks a sum of ${amountInWords(v.paid)}.` : amountInWords(inv.total_paise)}</div>
            {v.receipts.length > 0 && <div>Receipt: {v.receipts.join(", ")}</div>}
            {v.hasGst && v.inclusive && <div>Fees are inclusive of GST.</div>}
            <div>Computer generated bill. No signature required.</div>
            <hr /><div className="c">{thanks}</div>
          </div>
        </FormShell>
      );

      return (
        <FormShell title={`Bill ${inv.invoice_no}`} onPrinted={log} extra={extra} pageSize={paper}>
          <PagedBill key={paper} paper={paper} inv={inv} p={p} v={v} clinic={clinic} thanks={thanks} />
        </FormShell>
      );
    }}</Async>
  );
}

/**
 * A4/A5 bill laid out page by page: rows are measured in the browser, page 1 takes as many treatment rows as fit
 * under the header, further rows continue on the next sheets (with a short header and the column headings repeated),
 * and the totals block always stays in one piece on the last page.
 */
function PagedBill({ paper, inv, p, v, clinic, thanks }: { paper: "A4" | "A5"; inv: any; p: any; v: ReturnType<typeof billView>; clinic: any; thanks: string }) {
  const a5 = paper === "A5";
  const void_ = inv.status === "void";
  const [pages, setPages] = useState<number[][] | null>(null);
  const mref = useRef<HTMLDivElement>(null);
  const rates = [...new Set(v.rows.filter((r: any) => r.tax_paise > 0).map((r: any) => r.tax_bp as number))];
  const half = rates.length === 1 ? ` (${pct(rates[0] / 2)})` : "";
  const contact = [clinic.phone && `Tel: ${clinic.phone}`, clinic.email].filter(Boolean).join("  |  ");

  useLayoutEffect(() => {
    let alive = true;
    const measure = () => {
      const m = mref.current;
      if (!m || !alive) return;
      const px = (mm: number) => { const d = document.createElement("div"); d.style.height = `${mm}mm`; m.appendChild(d); const h = d.getBoundingClientRect().height; d.remove(); return h; };
      const q = (sel: string) => m.querySelector(sel) as HTMLElement;
      const top = m.getBoundingClientRect().top;
      const sheetH = px(a5 ? 210 : 297), reserve = px(a5 ? 13 : 18);
      const padTop = parseFloat(getComputedStyle(m).paddingTop);
      const table = q(".bl-items"), thead = q(".bl-items thead");
      const firstTop = table.getBoundingClientRect().top - top;
      const theadH = thead.getBoundingClientRect().height;
      const rowsH = [...m.querySelectorAll(".bl-items tbody tr")].map((r) => r.getBoundingClientRect().height);
      const bottomH = q(".bl-foot").getBoundingClientRect().bottom - table.getBoundingClientRect().bottom;
      const contH = q(".bl-cont").getBoundingClientRect().height + parseFloat(getComputedStyle(q(".bl-cont")).marginBottom);
      const extra = px(4); // the last row on each page has extra bottom padding
      const room = (k: number) => sheetH - reserve - (k === 0 ? firstTop : padTop + contH) - theadH - extra;
      // Whole bill on one sheet when it fits (no page-number footer is printed then, so only a small bottom margin is kept).
      const total = rowsH.reduce((a, h) => a + h, 0);
      if (firstTop + theadH + total + bottomH <= sheetH - px(a5 ? 7 : 9)) { setPages([rowsH.map((_, i) => i)]); return; }
      const out: number[][] = [[]];
      let used = 0;
      rowsH.forEach((h, i) => {
        if (out[out.length - 1].length && used + h > room(out.length - 1)) { out.push([]); used = 0; }
        out[out.length - 1].push(i); used += h;
      });
      // The totals must fit under the last rows; otherwise carry the last row over so the totals page is not bare.
      const last = out.length - 1;
      if (used + bottomH > room(last)) {
        if (out[last].length > 1) { const moved = out[last].pop()!; out.push([moved]); } else out.push([]);
      }
      setPages(out);
    };
    if (document.fonts?.ready) document.fonts.ready.then(measure); else measure();
    return () => { alive = false; };
  }, [a5, v.rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const Header = () => (
    <>
      <div className="bl-head">
        <div className="bl-logo"><img src="/clinic-logo.png" alt="" /></div>
        <div className="bl-org">
          <div className="nm">{LETTERHEAD.name}</div>
          <div className="sub">{LETTERHEAD.sub}</div>
          <div className="ln">{clinic.address}</div>
          <div className="ln">{contact}{v.gstin && <>{contact ? "  |  " : ""}<b>GSTIN: {v.gstin}</b></>}</div>
        </div>
      </div>
      <div className="bl-title">{v.title}{void_ && <small>CANCELLED</small>}</div>
      <div className="bl-info">
        <div>
          <div className="bl-h">PATIENT DETAILS</div>
          <div className="bl-pname">{p.name}</div>
          {(p.address || p.city) && <div>{[p.address, p.city].filter(Boolean).join(", ")}</div>}
          <div><b>OPD Reg No:</b> {p.patient_no}</div>
          {(ageText(p) || p.gender) && <div><b>Gender / Age:</b> {[genderLabel(p.gender), ageText(p)].filter(Boolean).join(" / ")}</div>}
          {p.mobile && <div><b>Contact:</b> {p.mobile}</div>}
        </div>
        <div>
          <div className="bl-h">BILL DETAILS</div>
          <div><b>Bill No.:</b> {inv.invoice_no}</div>
          <div><b>Bill Dt./Time:</b> {fmtDateTime(inv.created_at)}</div>
          {v.receipts.length > 0 && <div><b>Receipt No.:</b> {v.receipts.join(", ")}</div>}
          {inv.doctor_name && <div><b>Doctor:</b> {inv.doctor_name}</div>}
          {v.gstin && <div><b>Place of Supply:</b> {v.place}</div>}
          {Object.keys(v.methods).length > 0 && <div><b>Payment Mode:</b> {Object.keys(v.methods).map((m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m).join(", ")}</div>}
        </div>
      </div>
      <div className="bl-sec">PARTICULARS</div>
    </>
  );
  const Cont = () => (
    <div className="bl-cont"><b className="nw">{LETTERHEAD.short}</b><span>{v.title} <b>{inv.invoice_no}</b> · {p.name} (continued)</span></div>
  );
  const Items = ({ idx }: { idx: number[] }) => (
    <table className="bl-items">
      <colgroup>
        <col className="c-n" /><col />{v.showTooth && <col className="c-tooth" />}{v.hasGst && <col className="c-sac" />}
        <col className="c-qty" /><col className="c-rate" />{v.hasGst && <col className="c-gst" />}<col className="c-amt" />
      </colgroup>
      <thead><tr>
        <th className="n">Sr.</th><th>Treatment / Service</th>{v.showTooth && <th>Tooth</th>}{v.hasGst && <th>SAC</th>}
        <th className="r">Qty</th><th className="r">Rate</th>{v.hasGst && <th className="r">GST</th>}<th className="r">Amount (INR)</th>
      </tr></thead>
      <tbody>{idx.map((i) => { const it: any = v.rows[i]; return (
        <tr key={it.id}>
          <td className="n">{i + 1}</td><td className="d">{it.description}</td>{v.showTooth && <td>{it.tooth}</td>}{v.hasGst && <td>{inv.sac_code}</td>}
          <td className="r">{it.qty}</td><td className="r">{inr(it.unit_price_paise)}</td>
          {v.hasGst && <td className="r">{it.tax_bp && it.tax_paise ? pct(it.tax_bp) : "Exempt"}</td>}
          <td className="r">{inr(it.value)}</td>
        </tr>
      ); })}</tbody>
    </table>
  );
  const Bottom = () => (
    <>
      <div className="bl-bottom">
        <div />
        <div className="bl-tot">
          <div><span>Total Bill Amount</span><span>{inr(inv.subtotal_paise)}</span></div>
          <div><span>Discount</span><span>{inr(inv.discount_paise)}</span></div>
          {v.hasGst && <>
            <div><span>Taxable Value</span><span>{inr(v.taxableTotal)}</span></div>
            <div><span>CGST{half}</span><span>{inr(v.gst.cgst)}</span></div>
            <div><span>SGST{half}</span><span>{inr(v.gst.sgst)}</span></div>
          </>}
          <div className="sep grand"><span>Bill Amount</span><span>{inr(inv.total_paise)}</span></div>
          <div><span>Amount Paid</span><span>{inr(v.paid)}</span></div>
          <div className="bold"><span>Balance</span><span>{inr(v.bal)}</span></div>
        </div>
      </div>
      <div className="bl-words">
        <b>In Words:</b>
        {v.paid > 0 && !void_ ? `Received with thanks a sum of ${amountInWords(v.paid)}.` : amountInWords(inv.total_paise)}
      </div>
      <div className="bl-foot">
        <div>
          {inv.doctor_name && <div><b>Consulting Doctor:</b> {inv.doctor_name}{inv.doctor_qualification ? `, ${inv.doctor_qualification}` : ""}</div>}
          {v.hasGst && v.inclusive && <div><b>Note:</b> Treatment fees are inclusive of GST.</div>}
          {inv.notes && <div><b>Notes:</b> {inv.notes}</div>}
          <div>This is a computer generated bill and requires no signature.</div>
          <div className="thanks">{thanks}</div>
        </div>
      </div>
    </>
  );
  const cls = `fm-sheet bl ${a5 ? "a5" : ""}`;
  const all = v.rows.map((_: any, i: number) => i);
  if (!pages) return (
    // Off-screen copy used only to measure heights; replaced by the real pages straight away.
    <div ref={mref} className={cls} aria-hidden style={{ position: "absolute", left: -10000, top: 0, height: "auto", overflow: "visible", visibility: "hidden" }}>
      <Header /><Items idx={all} /><Bottom /><Cont />
    </div>
  );
  return (
    <>
      {pages.map((idx, k) => (
        <div key={k} className={cls}>
          {k === 0 ? <Header /> : <Cont />}
          {idx.length > 0 && <Items idx={idx} />}
          {k === pages.length - 1 ? <Bottom /> : <div className="bl-more">Continued on next page…</div>}
          {pages.length > 1 && <div className="bl-pg"><span>{inv.invoice_no} · {p.name}</span><span>Page {k + 1} of {pages.length}</span></div>}
        </div>
      ))}
    </>
  );
}

void Fragment;
