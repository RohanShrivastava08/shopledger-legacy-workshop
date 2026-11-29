const test = require('node:test');
const assert = require('node:assert/strict');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

// Synthetic fixtures only. These modules do not import the persistence layer.
// Literal expectations characterize today's results, including known discrepancies.
function line(overrides = {}) {
  return { id: 1, name: 'Synthetic item', sku: 'TEST-1', hsn: '1006', price: 100, qty: 1, ...overrides };
}

function billedOrder(items, coupon = '') {
  const totals = pricing.computeTotals(items, coupon);
  return {
    id: 42, date: '01/01/2026', customer: 'Synthetic customer',
    status: 'completed', paymentMode: 'cash', items, coupon,
    subtotal: totals.subtotal, discount: totals.discount,
    tax: totals.tax, total: totals.total
  };
}

test('REGRESSION: invoice total and GST breakdown match a mixed-slab discounted bill', () => {
  const order = billedOrder([
    line({ price: 600 }), line({ id: 2, price: 400, hsn: '0902' })
  ], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual({ total: figures.total, tax: figures.tax, discount: figures.discount,
    cgst: figures.cgst, sgst: figures.sgst, lineTax: figures.rows.map(r => r.lineTax) },
  { total: 991.8, tax: 91.8, discount: 100, cgst: 45.9, sgst: 45.9, lineTax: [27, 64.8] });
});

test('CURRENT BEHAVIOUR: an 18% item without a coupon matches billed totals', () => {
  const order = billedOrder([line({ hsn: '0902' })]);
  assert.equal(order.total, 118);
  assert.deepEqual(invoice.computeInvoiceFigures(order), {
    subtotal: 100, discount: 0, tax: 18, cgst: 9, sgst: 9, total: 118,
    rows: [{ name: 'Synthetic item', sku: 'TEST-1', hsn: '0902', qty: 1,
      price: 100, gstPercent: 18, line: 100, lineTax: 18 }]
  });
});

test('CURRENT BEHAVIOUR: invoice uses the same mixed HSN slabs as billing', () => {
  const order = billedOrder([
    line(), line({ id: 2, hsn: '0405' }), line({ id: 3, hsn: '0902' })
  ]);
  assert.equal(order.tax, 35);
  assert.equal(order.total, 335);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(r => r.gstPercent), [5, 12, 18]);
  assert.equal(figures.tax, 35);
  assert.equal(figures.total, 335);
});

test('CURRENT BEHAVIOUR: invoice discounts each line before calculating GST', () => {
  // Explicit percentages isolate discount timing from the HSN fallback discrepancy.
  const order = billedOrder([
    line({ price: 600, gstRate: 5 }),
    line({ id: 2, price: 400, hsn: '0902', gstRate: 18 })
  ], 'SAVE10');
  assert.deepEqual([order.subtotal, order.discount, order.tax, order.total], [1000, 100, 91.8, 991.8]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total],
    [100, 91.8, 45.9, 45.9, 991.8]);
  assert.deepEqual(figures.rows.map(r => r.lineTax), [27, 64.8]);
});

test('CURRENT BEHAVIOUR: invoice respects the percentage coupon discount cap', () => {
  const order = billedOrder([line({ price: 2000, hsn: '0902' })], 'SAVE10');
  assert.deepEqual([order.discount, order.tax, order.total], [150, 333, 2183]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [150, 333, 2183]);
});

test('CURRENT BEHAVIOUR: flat coupon reduces the invoice taxable amount', () => {
  const order = billedOrder([line({ price: 400, hsn: '0902' })], 'FLAT50');
  assert.deepEqual([order.discount, order.tax, order.total], [50, 63, 413]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [50, 63, 413]);
});

test('CURRENT BEHAVIOUR: invoice ignores a below-minimum flat coupon', () => {
  // Such coupons are rejected at checkout; invoice calculation itself does not validate them.
  const order = billedOrder([line({ price: 10, hsn: '0902' })], 'FLAT50');
  assert.deepEqual([order.discount, order.total], [0, 11.8]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [0, 1.8, 11.8]);
});

test('CURRENT BEHAVIOUR: invoice ignores inactive coupons like billing pricing', () => {
  const order = billedOrder([line({ price: 1000, hsn: '0902' })], 'DIWALI20');
  assert.deepEqual([order.discount, order.total], [0, 1180]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.total], [0, 1180]);
});

test('CURRENT BEHAVIOUR: invoice normalizes coupon case and whitespace', () => {
  const order = billedOrder([line({ price: 1000, hsn: '0902' })], ' save10 ');
  assert.equal(order.discount, 100);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.total], [100, 1062]);
});

test('CURRENT BEHAVIOUR: zero, decimal and percentage GST rates agree with billing', () => {
  for (const [gstRate, billedTax, invoiceTax, displayedPercent] of [
    [0, 0, 0, 0], [0.05, 5, 5, 5], [5, 5, 5, 5]
  ]) {
    const order = billedOrder([line({ gstRate })]);
    const figures = invoice.computeInvoiceFigures(order);
    assert.equal(order.tax, billedTax);
    assert.equal(figures.tax, invoiceTax);
    assert.equal(figures.rows[0].gstPercent, displayedPercent);
  }
});

test('CURRENT BEHAVIOUR: invoice sums rounded line GST like billing', () => {
  const order = billedOrder([line({ price: 0.03, hsn: '0902', qty: 1 }),
    line({ id: 2, price: 0.03, hsn: '0902', qty: 1 })]);
  assert.equal(order.tax, 0.02);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(r => r.lineTax), [0.01, 0.01]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});

test('CURRENT BEHAVIOUR: rendered invoice recalculates figures instead of printing stored amounts', () => {
  const order = { ...billedOrder([line()]), subtotal: 999, discount: 888, tax: 777, total: 666 };
  const html = invoice.render(order);
  assert.match(html, /Gross Subtotal<\/td><td class="r">₹100\.00/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹5\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹105\.00/);
  assert.match(html, /Order Ledger recorded total \(₹666\.00\)/);
  assert.match(html, /by -₹561\.00/);
  assert.match(html, /<td>CGST<\/td><td class="r">₹2\.50/);
  assert.match(html, /<td>SGST<\/td><td class="r">₹2\.50/);
});

test('CURRENT BEHAVIOUR: tax-only discrepancies flag reconciliation but show no invoice warning', () => {
  const order = billedOrder([line({ hsn: '0902' })]);
  order.tax = 17;
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  assert.equal(reconciliation.mismatchCount, 1);
  assert.equal(reconciliation.totalDelta, 0);
  assert.equal(reconciliation.rows[0].matched, false);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice:/);
});

test('CURRENT BEHAVIOUR: reconciliation skips cancelled orders and sums absolute total differences', () => {
  const under = { ...billedOrder([line()]), total: 92 }; // invoice 105, billed 92
  const over = { ...billedOrder([line()]), id: 43, total: 130 };
  const cancelled = { ...under, id: 44, status: 'cancelled' };
  const result = reports.getGstReconciliation({ orders: [under, over, cancelled] });
  assert.deepEqual([result.totalChecked, result.mismatchCount, result.totalDelta], [2, 2, 38]);
  assert.deepEqual(result.rows.map(r => [r.orderId, r.delta, r.matched]),
    [[42, 13, false], [43, -25, false]]);
});
