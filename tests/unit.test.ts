import { describe, expect, it } from "vitest";
import { amountInWords, applyBp, computeInvoice, formatINR, invoiceBalance, invoicePaymentStatus, rupeesToPaise, splitGst, taxInGross } from "../shared/money";
import { ALL_PERMANENT, ALL_PRIMARY, backupPrefix, backupPeriod, can, planRetention, sanitizeCaseSheet, sanitizeChartTeeth, toothName } from "../shared/domain";
import { buildZip, crc32, readZip, sniffMime, toCsv, toXlsx } from "../worker/src/lib/files";
import { PdfDoc, wrap } from "../worker/src/lib/pdf";
import { decryptBackup, encryptBackup, hashPassword, passwordProblem, verifyPassword } from "../worker/src/lib/crypto";
import { splitDump } from "../worker/src/backup";

describe("money", () => {
  it("parses rupee strings without floating point error", () => {
    expect(rupeesToPaise("0.1")).toBe(10);
    expect(rupeesToPaise("₹1,23,456.78")).toBe(12345678);
    expect(rupeesToPaise("19.99")).toBe(1999);
    expect(rupeesToPaise("")).toBe(0);
    expect(() => rupeesToPaise("12.345")).toThrow();
    expect(() => rupeesToPaise("abc")).toThrow();
  });
  it("formats Indian grouping", () => {
    expect(formatINR(12345678)).toBe("₹1,23,456.78");
    expect(formatINR(500000)).toBe("₹5,000.00");
    expect(formatINR(-150)).toBe("-₹1.50");
    expect(formatINR(1000000000)).toBe("₹1,00,00,000.00");
  });
  it("rounds tax half-up in basis points", () => {
    expect(applyBp(1001, 1800)).toBe(180); // 180.18 -> 180
    expect(applyBp(2500, 1800)).toBe(450);
    expect(applyBp(25, 2000)).toBe(5);
  });
  it("computes invoices and allocates discount exactly", () => {
    const t = computeInvoice([{ qty: 1, unitPricePaise: 450000 }, { qty: 2, unitPricePaise: 20000 }, { qty: 1, unitPricePaise: 333 }], 1001, false);
    expect(t.subtotalPaise).toBe(490333);
    expect(t.lines.reduce((a, l) => a + l.discountSharePaise, 0)).toBe(1001);
    expect(t.totalPaise).toBe(489332);
    const taxed = computeInvoice([{ qty: 1, unitPricePaise: 100000, taxBp: 1800 }], 10000, true);
    expect(taxed.taxPaise).toBe(16200);
    expect(taxed.totalPaise).toBe(106200);
    expect(() => computeInvoice([], 0, false)).toThrow();
    expect(() => computeInvoice([{ qty: 1, unitPricePaise: 100 }], 101, false)).toThrow();
    expect(() => computeInvoice([{ qty: 0, unitPricePaise: 100 }], 0, false)).toThrow();
    expect(() => computeInvoice([{ qty: 1, unitPricePaise: 1.5 }], 0, false)).toThrow();
  });
  it("GST inclusive prices: tax carved out of the fee, total unchanged, CGST + SGST add up", () => {
    expect(taxInGross(118000, 1800)).toBe(18000); // ₹1,180 incl. 18% = ₹1,000 + ₹180
    expect(taxInGross(500000, 1800)).toBe(76271); // ₹5,000 -> taxable ₹4,237.29
    expect(taxInGross(500000, 0)).toBe(0);
    const t = computeInvoice([{ qty: 1, unitPricePaise: 500000, taxBp: 1800 }, { qty: 2, unitPricePaise: 30000, taxBp: 0 }], 0, true, true);
    expect(t.totalPaise).toBe(560000); // patient pays exactly the listed fees
    expect(t.taxPaise).toBe(76271);
    expect(t.lines[0].taxablePaise + t.lines[0].taxPaise).toBe(500000);
    expect(t.lines[1].taxablePaise).toBe(60000);
    const off = computeInvoice([{ qty: 1, unitPricePaise: 500000, taxBp: 1800 }], 0, false, true);
    expect(off.taxPaise).toBe(0); // GST switched off in settings
    for (const tax of [0, 1, 76271, 18000]) { const g = splitGst(tax); expect(g.cgst + g.sgst).toBe(tax); expect(g.sgst - g.cgst).toBeLessThanOrEqual(1); }
  });
  it("calculates balances and statuses", () => {
    const b = { totalPaise: 500000, paidPaise: 300000, refundedPaise: 0, creditedPaise: 0 };
    expect(invoiceBalance(b)).toBe(200000);
    expect(invoicePaymentStatus(b)).toBe("partial");
    expect(invoicePaymentStatus({ ...b, paidPaise: 500000 })).toBe("paid");
    expect(invoicePaymentStatus({ ...b, paidPaise: 0 })).toBe("unpaid");
    expect(invoicePaymentStatus({ ...b, paidPaise: 500000, creditedPaise: 10000 })).toBe("overpaid");
    expect(invoiceBalance({ ...b, paidPaise: 500000, refundedPaise: 20000 })).toBe(20000);
  });
  it("writes amounts in Indian English", () => {
    expect(amountInWords(500000)).toBe("Five Thousand Rupees Only");
    expect(amountInWords(12345678)).toBe("One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees and Seventy Eight Paise Only");
    expect(amountInWords(1000000000)).toBe("One Crore Rupees Only");
  });
});

describe("odontogram & clinical", () => {
  it("has 32 permanent and 20 primary FDI teeth", () => {
    expect(ALL_PERMANENT).toHaveLength(32);
    expect(ALL_PRIMARY).toHaveLength(20);
    expect(new Set(ALL_PERMANENT).size).toBe(32);
    expect(toothName(46)).toBe("Lower right first molar");
    expect(toothName(61)).toBe("Upper left central incisor (primary)");
  });
  it("validates chart data", () => {
    expect(() => sanitizeChartTeeth({ 19: { condition: "caries" } })).toThrow();
    expect(() => sanitizeChartTeeth({ 11: { condition: "rotten" } })).toThrow();
    const t = sanitizeChartTeeth({ 11: { condition: "caries", surfaces: ["M", "M", "Z"], diagnosis: 5 } });
    expect(t["11"].surfaces).toEqual(["M"]);
    expect(t["11"].diagnosis).toBe("");
  });
  it("sanitizes case sheets", () => {
    const d = sanitizeCaseSheet({ complaint: { main: "Pain", extra: "x" }, diagnosis: 7, followUp: { date: "tomorrow" } });
    expect(d.complaint.main).toBe("Pain");
    expect((d.complaint as any).extra).toBeUndefined();
    expect(d.diagnosis).toBe("");
    expect(d.followUp.date).toBe("");
  });
});

describe("permissions", () => {
  it("restricts by role", () => {
    expect(can("receptionist", "billing.write")).toBe(true);
    expect(can("receptionist", "clinical.view")).toBe(false);
    expect(can("dentist", "billing.view")).toBe(false);
    expect(can("accountant", "reports.view")).toBe(true);
    expect(can("assistant", "clinical.approve")).toBe(false);
    expect(can(null, "dashboard.view")).toBe(false);
  });
});

describe("backups", () => {
  it("names folders consistently", () => {
    expect(backupPeriod(new Date("2026-12-01T02:00:00Z"))).toBe("2026_12");
    expect(backupPrefix("2026_10")).toBe("MARUDHAMANI_DENTAL_BACKUPS/2026/2026_10/");
    expect(() => backupPrefix("2026-10")).toThrow();
  });
  it("keeps the newest N verified backups and never counts failed ones", () => {
    const b = (id: string, period: string, status = "success", verified = true) => ({ id, period, status, verified });
    const plan = planRetention([b("a", "2026_08"), b("b", "2026_09"), b("c", "2026_10"), b("d", "2026_11"), b("f", "2026_12", "failed", false), b("u", "2026_07", "success", false)], 3);
    expect(plan.kept).toEqual(["d", "c", "b"]);
    expect(plan.deletable).toEqual(["a"]);
    expect(planRetention([b("a", "2026_08")], 3).deletable).toEqual([]);
  });
  it("encrypts with AES-GCM and detects tampering / wrong path", async () => {
    const key = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
    const data = new TextEncoder().encode("patient data");
    const enc = await encryptBackup(data, key, "path/a");
    expect(new TextDecoder().decode(await decryptBackup(enc, key, "path/a"))).toBe("patient data");
    await expect(decryptBackup(enc, key, "path/b")).rejects.toThrow();
    enc[enc.length - 1] ^= 1;
    await expect(decryptBackup(enc, key, "path/a")).rejects.toThrow();
  });
  it("splits dumps one statement per line", () => {
    expect(splitDump("-- c\nA;\n\nB;\n")).toEqual(["A;", "B;"]);
  });
});

describe("passwords", () => {
  it("hashes with a pepper and verifies", async () => {
    const h = await hashPassword("Correct#Horse9", "pepper-pepper-pepper");
    expect(h.startsWith("pbkdf2-sha256$100000$")).toBe(true);
    expect(await verifyPassword("Correct#Horse9", h, "pepper-pepper-pepper")).toBe(true);
    expect(await verifyPassword("Correct#Horse8", h, "pepper-pepper-pepper")).toBe(false);
    expect(await verifyPassword("Correct#Horse9", h, "other-pepper-pepper!")).toBe(false);
  });
  it("enforces strength", () => {
    expect(passwordProblem("short", "u")).toBeTruthy();
    expect(passwordProblem("reception2026!A", "reception")).toBeTruthy();
    expect(passwordProblem("alllowercaseletters", "u")).toBeTruthy();
    expect(passwordProblem("Good#Password2026", "u")).toBeNull();
  });
});

describe("file writers", () => {
  it("round-trips zip archives with correct CRC", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const z = buildZip([{ name: "a.txt", data: new TextEncoder().encode("hello") }, { name: "dir/b.bin", data: new Uint8Array([1, 2, 3]) }]);
    const r = readZip(z);
    expect(r.map((e) => e.name)).toEqual(["a.txt", "dir/b.bin"]);
    expect(new TextDecoder().decode(r[0].data)).toBe("hello");
  });
  it("escapes CSV and blocks formula injection", () => {
    const csv = toCsv(["a", "b"], [["=HYPERLINK(\"x\")", 'He said "hi", ok'], [5, null]]);
    expect(csv).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csv).toContain('"He said ""hi"", ok"');
  });
  it("builds a valid xlsx container", () => {
    const x = toXlsx("Report", ["Name", "Amount"], [["A & B <x>", 12.5]]);
    const names = readZip(x).map((e) => e.name);
    expect(names).toContain("xl/worksheets/sheet1.xml");
    expect(new TextDecoder().decode(readZip(x).find((e) => e.name.endsWith("sheet1.xml"))!.data)).toContain("A &amp; B &lt;x&gt;");
  });
  it("sniffs uploads by content, not extension", () => {
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(new TextEncoder().encode("%PDF-1.4 /JavaScript (app.alert)"))).toBe("application/pdf+active");
    expect(sniffMime(new TextEncoder().encode("<html><script>"))).toBeNull();
  });
  it("produces a PDF and wraps text", () => {
    const d = new PdfDoc("A4", { title: "Clinic", lines: ["Erode"] });
    d.title("Test ₹ – “quotes”");
    d.table(["A", "B"], Array.from({ length: 80 }, (_, i) => [String(i), "row"]), [1, 1]);
    const bytes = d.build();
    const s = new TextDecoder().decode(bytes);
    expect(s.startsWith("%PDF-1.4")).toBe(true);
    expect(s).toContain("Rs. ");
    expect(d.pages.length).toBeGreaterThan(1);
    expect(wrap("word ".repeat(50), 10, 100).length).toBeGreaterThan(3);
  });
});
