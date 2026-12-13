// Browser fixture for the production OrderForm. Bundled by scripts/tests/order-form-browser.mjs
// with stubs for the server action and router; never shipped with the app.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { OrderForm } from '@/components/orders/order-form';
import type { CatalogProduct } from '@/lib/orders';
import messages from '../../../messages/en.json';

type Submission = { windowId: string | null; deliveryDate: string; items: { product_id: string; quantity: number }[] };
const page = window as unknown as {
  submission?: Submission; submissions: number; holdSubmission?: boolean; finishSubmission?: () => void;
  capacityRequests: { date: string; orderId?: string | null }[]; capacityByDate: Record<string, Record<string, number>>;
};
page.submissions = 0;
page.capacityRequests = [];

const progress = document.getElementById('test-progress');
if (progress) progress.textContent = 'Bundle loaded; rendering OrderForm';

const base: CatalogProduct = {
  id: 'c0000000-0000-0000-0000-00000000000c', category_id: null, name_ar: 'وزن', name_en: 'Weight cake',
  description_ar: null, description_en: null, unit: 'kg', min_quantity: 0.5, quantity_step: 0.5,
  lead_days: 0, daily_capacity: null, is_active: true
};
const active = base;
const inactive: CatalogProduct = { ...base, id: 'c0000000-0000-0000-0000-00000000000d', name_en: 'Inactive cake', unit: 'piece', min_quantity: 1, quantity_step: 1, is_active: false, existing_quantity: 4 };
const tray: CatalogProduct = { ...base, id: 'c0000000-0000-0000-0000-00000000000e', name_en: 'Tray', unit: 'tray', min_quantity: 2, quantity_step: 2, existing_quantity: 6 };
const retiredWindow = { id: 'e0000000-0000-0000-0000-00000000000a', label_ar: 'قديمة', label_en: 'Retired', start_time: '20:00:00', end_time: '21:00:00', is_active: false };
const openWindow = { id: 'e0000000-0000-0000-0000-00000000000b', label_ar: 'مسائية', label_en: 'Evening', start_time: '22:00:00', end_time: '23:00:00', is_active: true };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const later = new Date(`${today}T00:00:00Z`);
later.setUTCDate(later.getUTCDate() + 2);
const laterIso = later.toISOString().slice(0, 10);
// Remaining capacity returned by the stubbed server action, per delivery day.
page.capacityByDate = { [laterIso]: { 'c0000000-0000-0000-0000-00000000000e': 8 }, [today]: { 'c0000000-0000-0000-0000-00000000000e': 3 } };
const remainingText = (id: string) => document.querySelector(`[data-remaining="${id}"]`)?.textContent ?? '';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');
createRoot(container).render(
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Riyadh">
    <OrderForm
      mode="edit"
      basePath="/orders"
      data={{ products: [active, inactive, tray], categories: [], windows: [retiredWindow, openWindow], branches: [], closedDates: [], cutoff: '23:59', maxDaysAhead: 30 }}
      initial={{
        orderId: 'd0000000-0000-0000-0000-00000000000a', revision: 1, deliveryDate: laterIso, windowId: retiredWindow.id,
        items: [{ product_id: inactive.id, quantity: 4 }, { product_id: tray.id, quantity: 6 }]
      }}
    />
  </NextIntlClientProvider>
);

const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
async function until(condition: () => boolean, label: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await pause();
  }
  throw new Error(`Timed out: ${label}`);
}
async function change(input: HTMLInputElement | HTMLSelectElement, text: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, text);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  await pause();
}
async function blur(input: HTMLInputElement) {
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await pause();
}
function report(status: 'passed' | 'failed', body: unknown) {
  const out = document.createElement('pre');
  out.id = 'test-results';
  out.dataset.status = status;
  out.textContent = JSON.stringify(body);
  document.body.append(out);
}

void (async () => {
  const checks: string[] = [];
  const assert = (condition: unknown, label: string) => {
    if (!condition) throw new Error(label);
    checks.push(label);
  };
  try {
    for (let n = 0; n < 50 && !document.querySelector('input[inputmode="decimal"]'); n++) await pause();
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]'));
    assert(inputs.length === 3, 'Existing inactive item stays visible');
    const [weight, old, trayInput] = inputs;
    const save = document.querySelector<HTMLButtonElement>('aside button.btn-primary');
    const windowSelect = document.querySelector<HTMLSelectElement>('#delivery_window');
    const dateInput = document.querySelector<HTMLInputElement>('#delivery_date');
    if (!save || !windowSelect || !dateInput) throw new Error('Form controls missing');
    const submit = async () => {
      await until(() => !save.disabled, 'previous request completes');
      const before = page.submissions;
      save.click();
      await pause();
      if (page.holdSubmission) {
        await until(() => page.submissions > before && Boolean(page.finishSubmission) && save.disabled, 'held request starts');
      } else {
        await until(() => !save.disabled, 'request completes');
      }
    };

    // Inactive item: keep, reduce, never increase.
    assert(old.value === '4', 'Inactive quantity is preserved on load');
    assert(old.parentElement?.querySelectorAll('button')[1]?.disabled, 'Increasing inactive product above original quantity is disabled');
    await change(old, '5');
    assert(old.value === '4', 'Typing a larger inactive quantity is rejected');
    await change(old, '3');
    assert(old.value === '3', 'An inactive quantity can be reduced');

    // Changed quantities follow today's min/step (matches the database rule).
    await change(trayInput, '3'); await blur(trayInput);
    assert(trayInput.value === '4', 'Reduced quantity is rounded to the product step');
    await change(trayInput, '1'); await blur(trayInput);
    assert(trayInput.value === '2', 'Reduced quantity respects the product minimum');
    await change(trayInput, '6'); await blur(trayInput);
    assert(trayInput.value === '6', 'Untouched saved quantity is kept as is');

    // A retired window stays selected for a same-schedule edit without new demand.
    assert(windowSelect.value === retiredWindow.id, 'Order keeps its retired delivery window');
    assert(/no longer offered/.test(windowSelect.selectedOptions[0]?.textContent ?? ''), 'Retired window is labelled');
    await submit();
    let sent = page.submission;
    assert(page.submissions === 1, 'Reduction-only edit reaches the server');
    assert(sent?.items.some((i) => i.product_id === inactive.id && i.quantity === 3), 'Submit retains the inactive order item');
    assert(sent?.windowId === retiredWindow.id, 'Same-schedule edit keeps the retired window');

    // Decimal entry (regression from 0.2.0).
    await change(weight, '1'); await change(weight, '1.');
    assert(weight.value === '1.', 'Decimal separator remains while typing');
    await change(weight, '1.5');
    assert(weight.value === '1.5', 'Typing 1.5 preserves the intended quantity');
    await change(weight, '١٫٥');
    assert(weight.value === '1.5', 'Arabic decimal input is normalized correctly');

    // New demand on a retired window is stopped before reaching the server.
    await submit();
    assert(page.submissions === 1, 'Adding quantities on a retired window is blocked in the form');
    assert(document.querySelector('[role="alert"]')?.textContent?.includes('delivery window'), 'Form explains the window must change');
    await change(windowSelect, openWindow.id);
    await submit();
    sent = page.submission;
    assert(page.submissions === 2 && sent?.windowId === openWindow.id, 'Choosing an open window allows the edit');
    assert(sent?.items.some((i) => i.product_id === active.id && i.quantity === 1.5), 'Submit sends decimal quantity 1.5');
    await change(dateInput, today);
    await submit();
    assert(page.submissions === 3 && page.submission?.deliveryDate === today, 'Rescheduling with an open window is sent');

    await change(old, '');
    await submit();
    assert(!page.submission?.items.some((i) => i.product_id === inactive.id), 'Explicit removal is respected');

    // A slow request must not let the user change a schedule or note that was already sent.
    page.holdSubmission = true;
    await submit();
    const formControls = Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('#root input, #root select, #root textarea'));
    assert(formControls.every((control) => control.disabled), 'All editable fields are frozen during a pending request');
    assert(save.disabled && save.getAttribute('aria-busy') === 'true', 'Pending request disables submission and announces progress');
    page.finishSubmission?.();
    page.holdSubmission = false;
    await until(() => !save.disabled, 'failed request restores controls');
    assert(formControls.every((control) => !control.disabled), 'A failed request restores editable fields for retry');
    // Remaining capacity: requested for the shown day, excluding this order's own booking.
    assert(page.capacityRequests.some((r) => r.date === laterIso && r.orderId === 'd0000000-0000-0000-0000-00000000000a'),
      'Remaining capacity is requested for the original day and excludes the edited order');
    assert(page.capacityRequests.some((r) => r.date === today), 'Changing the day reloads remaining capacity');
    assert(remainingText(active.id) === '', 'Products without a capacity limit show no remaining line');
    await until(() => remainingText(tray.id).includes('More than is left for the delivery day (3'), 'over-capacity warning');
    assert(true, 'A quantity above the new day\'s remaining capacity is flagged before sending');
    await change(trayInput, '2'); await blur(trayInput);
    await until(() => remainingText(tray.id).startsWith('Left for the delivery day: 3'), 'remaining shown');
    assert(true, 'Within capacity, the remaining quantity for the day is shown');
    report('passed', { passed: checks.length, checks });
  } catch (error) {
    report('failed', { checks, error: String(error) });
  }
})();
