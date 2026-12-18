/**
 * Decimal-safe money helpers. All amounts are integer paise (1 rupee = 100 paise).
 * Never use floating point for stored amounts.
 */

export type Paise = number;

export function assertPaise(n: number, label = "amount"): asserts n is Paise {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be a whole number of paise`);
}

/** Parse a user-entered rupee string ("1,250.50", "₹ 300") into paise without float maths. */
export function rupeesToPaise(input: string | number): Paise {
  const s = String(input).replace(/[₹,\s]/g, "").trim();
  if (s === "") return 0;
  const m = /^(-)?(\d+)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount: ${input}`);
  const sign = m[1] ? -1 : 1;
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  const v = sign * (whole * 100 + frac);
  if (!Number.isSafeInteger(v)) throw new Error("Amount too large");
  return v;
}

/** Format paise as an Indian-grouped rupee string, e.g. 12345678 -> "₹1,23,456.78". */
export function formatINR(paise: Paise, opts: { symbol?: boolean; decimals?: boolean } = {}): string {
  const { symbol = true, decimals = true } = opts;
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  const s = String(rupees);
  let grouped: string;
  if (s.length <= 3) grouped = s;
  else {
    const last3 = s.slice(-3);
    const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = `${rest},${last3}`;
  }
  const out = `${symbol ? "₹" : ""}${grouped}${decimals ? "." + String(p).padStart(2, "0") : ""}`;
  return neg ? `-${out}` : out;
}

/** paise * basisPoints / 10000 with round-half-up (basis points: 1800 = 18%). */
export function applyBp(paise: Paise, bp: number): Paise {
  assertPaise(paise);
  if (!Number.isInteger(bp) || bp < 0) throw new Error("rate must be non-negative basis points");
  const num = paise * bp;
  return Math.floor((num + 5000) / 10000);
}

export interface LineInput {
  qty: number;
  unitPricePaise: Paise;
  taxBp?: number;
}

export interface LineResult {
  lineTotalPaise: Paise;
  discountSharePaise: Paise;
  /** Value the tax is charged on (after discount; excluding the tax itself). */
  taxablePaise: Paise;
  taxPaise: Paise;
}

export interface InvoiceTotals {
  lines: LineResult[];
  subtotalPaise: Paise;
  discountPaise: Paise;
  taxPaise: Paise;
  totalPaise: Paise;
}

/** Tax contained in a tax-inclusive amount: gross - gross * 10000 / (10000 + bp), taxable part rounded half-up. */
export function taxInGross(gross: Paise, bp: number): Paise {
  assertPaise(gross);
  if (!Number.isInteger(bp) || bp < 0) throw new Error("rate must be non-negative basis points");
  if (bp === 0 || gross === 0) return 0;
  const d = 10000 + bp;
  const taxable = Math.floor((gross * 10000 * 2 + d) / (2 * d));
  return gross - taxable;
}

/** Split GST into CGST + SGST (intra-state supply). Any odd paisa goes to SGST so the halves always add up. */
export function splitGst(taxPaise: Paise): { cgst: Paise; sgst: Paise } {
  const cgst = Math.floor(taxPaise / 2);
  return { cgst, sgst: taxPaise - cgst };
}

/**
 * Compute an invoice. The discount is spread across lines in proportion to line value
 * (largest-remainder so shares add up exactly), and tax applies to each line after its discount share.
 */
export function computeInvoice(lines: LineInput[], discountPaise: Paise, taxEnabled: boolean, taxInclusive = false): InvoiceTotals {
  if (lines.length === 0) throw new Error("At least one billing item is required");
  assertPaise(discountPaise, "discount");
  if (discountPaise < 0) throw new Error("Discount cannot be negative");
  const totals = lines.map((l, i) => {
    if (!Number.isInteger(l.qty) || l.qty <= 0 || l.qty > 1000) throw new Error(`Line ${i + 1}: quantity must be a whole number from 1 to 1000`);
    assertPaise(l.unitPricePaise, `Line ${i + 1} price`);
    if (l.unitPricePaise < 0) throw new Error(`Line ${i + 1}: price cannot be negative`);
    return l.qty * l.unitPricePaise;
  });
  const subtotal = totals.reduce((a, b) => a + b, 0);
  if (discountPaise > subtotal) throw new Error("Discount cannot exceed the subtotal");

  // Largest-remainder allocation of the discount.
  const shares = totals.map(() => 0);
  if (discountPaise > 0 && subtotal > 0) {
    const raw = totals.map((t, i) => ({ i, floor: Math.floor((t * discountPaise) / subtotal), rem: (t * discountPaise) % subtotal }));
    let allocated = raw.reduce((a, r) => a + r.floor, 0);
    raw.forEach((r) => (shares[r.i] = r.floor));
    raw.sort((a, b) => b.rem - a.rem || a.i - b.i);
    for (let k = 0; allocated < discountPaise; k++, allocated++) shares[raw[k % raw.length].i] += 1;
  }

  const results: LineResult[] = totals.map((t, i) => {
    const net = t - shares[i];
    const bp = taxEnabled ? lines[i].taxBp ?? 0 : 0;
    // Inclusive: the price already contains GST, so the tax is carved out of it. Exclusive: GST is added on top.
    const tax = taxInclusive ? taxInGross(net, bp) : applyBp(net, bp);
    return { lineTotalPaise: t, discountSharePaise: shares[i], taxablePaise: taxInclusive ? net - tax : net, taxPaise: tax };
  });
  const tax = results.reduce((a, r) => a + r.taxPaise, 0);
  return { lines: results, subtotalPaise: subtotal, discountPaise, taxPaise: tax, totalPaise: subtotal - discountPaise + (taxInclusive ? 0 : tax) };
}

export interface BalanceInput {
  totalPaise: Paise;
  paidPaise: Paise;
  refundedPaise: Paise;
  creditedPaise: Paise;
}

/** Amount still owed on an invoice. Negative means the patient has been overpaid (refund due). */
export function invoiceBalance(b: BalanceInput): Paise {
  return b.totalPaise - b.creditedPaise - (b.paidPaise - b.refundedPaise);
}

export function invoicePaymentStatus(b: BalanceInput): "paid" | "partial" | "unpaid" | "overpaid" {
  const bal = invoiceBalance(b);
  const netPaid = b.paidPaise - b.refundedPaise;
  if (bal < 0) return "overpaid";
  if (bal === 0) return "paid";
  return netPaid > 0 ? "partial" : "unpaid";
}

/** Indian-English amount in words for receipts, e.g. 150050 -> "One Thousand Five Hundred Rupees and Fifty Paise Only". */
export function amountInWords(paise: Paise): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? " " + ones[n % 10] : ""}`);
  const three = (n: number) => {
    const h = Math.floor(n / 100), r = n % 100;
    return [h ? `${ones[h]} Hundred` : "", r ? two(r) : ""].filter(Boolean).join(" ");
  };
  const words = (n: number): string => {
    if (n === 0) return "Zero";
    const parts: string[] = [];
    const crore = Math.floor(n / 10000000); n %= 10000000;
    const lakh = Math.floor(n / 100000); n %= 100000;
    const thousand = Math.floor(n / 1000); n %= 1000;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (n) parts.push(three(n));
    return parts.join(" ");
  };
  const abs = Math.abs(paise);
  const r = Math.floor(abs / 100), p = abs % 100;
  return `${words(r)} Rupees${p ? ` and ${two(p)} Paise` : ""} Only`;
}
