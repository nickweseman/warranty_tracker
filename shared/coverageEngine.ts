import type {
  CoverageLayer,
  CoverageLayerInput,
  CoverageLayerKind,
  HolidayWindow,
  ItemWithDetails,
  PaymentCard,
  PlanTemplate,
  RetailerPreset,
} from './schemas';
import { evaluateItemReadiness } from './claimReadiness';

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(iso: string, days: number): string {
  const dt = parseIsoDate(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatIsoDate(dt);
}

export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const targetMonthIndex = m - 1 + months;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  return formatIsoDate(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function diffDays(fromIso: string, toIso: string): number {
  const fromMs = parseIsoDate(fromIso).getTime();
  const toMs = parseIsoDate(toIso).getTime();
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function getTodayChicagoIso(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

export function applyHolidayWindow(
  purchaseDate: string,
  standardEndDate: string,
  holidayWindow?: HolidayWindow | null
): string {
  if (!holidayWindow) return standardEndDate;

  const purchaseYear = Number(purchaseDate.slice(0, 4));
  const purchaseMd = purchaseDate.slice(5, 10);
  const { startMonthDay, endMonthDay, extendedUntilMonthDay } = holidayWindow;

  const wrapsYear = startMonthDay > endMonthDay;
  let inWindow = false;
  let endYear = purchaseYear;

  if (!wrapsYear) {
    inWindow = purchaseMd >= startMonthDay && purchaseMd <= endMonthDay;
    endYear = extendedUntilMonthDay < startMonthDay ? purchaseYear + 1 : purchaseYear;
  } else {
    if (purchaseMd >= startMonthDay) {
      inWindow = true;
      endYear = purchaseYear + 1;
    } else if (purchaseMd <= endMonthDay) {
      inWindow = true;
      endYear = purchaseYear;
    }
  }

  if (!inWindow) return standardEndDate;

  const holidayEndDate = `${endYear}-${extendedUntilMonthDay}`;
  return holidayEndDate > standardEndDate ? holidayEndDate : standardEndDate;
}

export interface ManufacturerWarrantyDraft {
  enabled: boolean;
  durationMonths: number;
  providerName?: string;
  portalUrl?: string;
  phone?: string;
  termsSummary?: string;
  requiredDocs?: string[];
}

export interface ThirdPartyPlanDraft {
  enabled: boolean;
  template?: PlanTemplate | null;
  providerName?: string;
  durationMonths?: number;
  stackMode?: 'concurrent' | 'stacked_after_mfg';
  deductibleUsd?: number;
  policyNumber?: string;
  portalUrl?: string;
  phone?: string;
  termsSummary?: string;
  requiredDocs?: string[];
}

export interface MerchantReturnDraft {
  enabled: boolean;
  returnDays?: number;
  returnAnchor?: 'delivery' | 'purchase';
  freeReturn?: boolean;
  portalUrl?: string;
  phone?: string;
  termsSummary?: string;
  requiredDocs?: string[];
}

export interface ComputeCoverageParams {
  purchaseDate: string;
  deliveryDate?: string;
  merchantName: string;
  brand?: string;
  retailer?: RetailerPreset | null;
  paymentCard?: PaymentCard | null;
  merchantReturn?: MerchantReturnDraft | null;
  manufacturerWarranty?: ManufacturerWarrantyDraft | null;
  thirdPartyPlan?: ThirdPartyPlanDraft | null;
}

export function computeCoverageLayers(params: ComputeCoverageParams): CoverageLayerInput[] {
  const {
    purchaseDate,
    deliveryDate,
    merchantName,
    brand,
    retailer,
    paymentCard,
    merchantReturn,
    manufacturerWarranty,
    thirdPartyPlan,
  } = params;

  const layers: CoverageLayerInput[] = [];

  // 1. Merchant Return Window
  const returnEnabled = merchantReturn ? merchantReturn.enabled : Boolean(retailer);
  if (returnEnabled) {
    const returnDays = merchantReturn?.returnDays ?? retailer?.defaultReturnDays ?? 30;
    const anchor = merchantReturn?.returnAnchor ?? retailer?.returnAnchor ?? 'purchase';
    const startDate = anchor === 'delivery' && deliveryDate ? deliveryDate : purchaseDate;
    const standardEnd = addDays(startDate, returnDays);
    const endDate = applyHolidayWindow(purchaseDate, standardEnd, retailer?.holidayWindow);
    const holidayApplied = endDate > standardEnd;

    const summaryParts: string[] = [];
    if (merchantReturn?.termsSummary) {
      summaryParts.push(merchantReturn.termsSummary);
    } else if (retailer?.restockingFeeNote) {
      summaryParts.push(retailer.restockingFeeNote);
    }
    if (holidayApplied) {
      summaryParts.push(`Holiday return extension applied (extended through ${endDate}).`);
    }

    layers.push({
      kind: 'merchant_return',
      providerName: retailer?.name ?? merchantName,
      startDate,
      endDate,
      freeReturn: merchantReturn?.freeReturn ?? retailer?.freeReturn ?? true,
      portalUrl: merchantReturn?.portalUrl ?? retailer?.returnPortalUrl,
      phone: merchantReturn?.phone ?? retailer?.supportPhone,
      termsSummary: summaryParts.length > 0 ? summaryParts.join(' ') : undefined,
      requiredDocs: merchantReturn?.requiredDocs ?? ['receipt', 'order_number'],
      alertsMuted: false,
    });
  }

  // 2. Credit Card Return Protection
  if (paymentCard?.returnProtection.enabled && paymentCard.returnProtection.days > 0) {
    const rp = paymentCard.returnProtection;
    layers.push({
      kind: 'card_return_protection',
      providerName: `${paymentCard.nickname} (Return Protection)`,
      startDate: purchaseDate,
      endDate: addDays(purchaseDate, rp.days),
      coverageCapUsd: rp.maxPerItemUsd,
      portalUrl: rp.portalUrl,
      phone: rp.phone,
      termsSummary: rp.termsSummary,
      requiredDocs: ['receipt', 'card_statement'],
      alertsMuted: false,
    });
  }

  // 3. Credit Card Purchase Protection
  if (paymentCard?.purchaseProtection.enabled && paymentCard.purchaseProtection.days > 0) {
    const pp = paymentCard.purchaseProtection;
    layers.push({
      kind: 'card_purchase_protection',
      providerName: `${paymentCard.nickname} (Purchase Protection)`,
      startDate: purchaseDate,
      endDate: addDays(purchaseDate, pp.days),
      coverageCapUsd: pp.maxPerItemUsd,
      portalUrl: pp.portalUrl,
      phone: pp.phone,
      termsSummary: pp.termsSummary,
      requiredDocs: ['receipt', 'card_statement'],
      alertsMuted: false,
    });
  }

  // 4. Manufacturer Warranty
  let mfgEndDate: string | null = null;
  let mfgDurationMonths = 0;
  if (manufacturerWarranty?.enabled && manufacturerWarranty.durationMonths > 0) {
    mfgDurationMonths = manufacturerWarranty.durationMonths;
    const mfgStart = deliveryDate && deliveryDate > purchaseDate ? deliveryDate : purchaseDate;
    mfgEndDate = addMonths(mfgStart, mfgDurationMonths);
    layers.push({
      kind: 'manufacturer_warranty',
      providerName:
        manufacturerWarranty.providerName?.trim() ||
        (brand?.trim() ? `${brand.trim()} Manufacturer Warranty` : 'Manufacturer Warranty'),
      startDate: mfgStart,
      endDate: mfgEndDate,
      portalUrl: manufacturerWarranty.portalUrl,
      phone: manufacturerWarranty.phone,
      termsSummary: manufacturerWarranty.termsSummary,
      requiredDocs: manufacturerWarranty.requiredDocs ?? ['receipt', 'serial_number'],
      alertsMuted: false,
    });
  }

  // 5. 3rd-Party Protection Plan
  let thirdPartyEndDate: string | null = null;
  if (thirdPartyPlan?.enabled) {
    const tpl = thirdPartyPlan.template;
    const durationMonths = thirdPartyPlan.durationMonths ?? tpl?.defaultDurationMonths ?? 24;
    const stackMode = thirdPartyPlan.stackMode ?? tpl?.stackMode ?? 'stacked_after_mfg';
    const providerName = thirdPartyPlan.providerName?.trim() || tpl?.provider || '3rd-Party Plan';

    if (durationMonths > 0) {
      const tpStart =
        stackMode === 'stacked_after_mfg' && mfgEndDate
          ? addDays(mfgEndDate, 1)
          : deliveryDate && deliveryDate > purchaseDate
            ? deliveryDate
            : purchaseDate;
      thirdPartyEndDate = addMonths(tpStart, durationMonths);

      layers.push({
        kind: 'third_party_warranty',
        providerName,
        policyNumber: thirdPartyPlan.policyNumber,
        startDate: tpStart,
        endDate: thirdPartyEndDate,
        deductibleUsd: thirdPartyPlan.deductibleUsd ?? tpl?.defaultDeductibleUsd ?? 0,
        portalUrl: thirdPartyPlan.portalUrl ?? tpl?.claimPortalUrl,
        phone: thirdPartyPlan.phone ?? tpl?.supportPhone,
        termsSummary: thirdPartyPlan.termsSummary,
        requiredDocs:
          thirdPartyPlan.requiredDocs ?? tpl?.requiredDocs ?? ['receipt', 'serial_number', 'warranty_terms'],
        alertsMuted: false,
      });
    }
  }

  // 6. Auto-Stacked Credit Card Extended Warranty
  if (paymentCard?.extendedWarranty.enabled && mfgEndDate && mfgDurationMonths > 0) {
    const ew = paymentCard.extendedWarranty;
    const maxOriginalMonths = Math.round(ew.maxOriginalYears * 12);
    const extraMonthsCap = Math.round(ew.extraYears * 12);

    if (mfgDurationMonths <= maxOriginalMonths && extraMonthsCap > 0) {
      // Matches original manufacturer warranty length up to card's extraYears cap
      const addedMonths = Math.min(mfgDurationMonths, extraMonthsCap);
      const baseEnd =
        ew.stacksAfterThirdParty && thirdPartyEndDate && thirdPartyEndDate > mfgEndDate
          ? thirdPartyEndDate
          : mfgEndDate;
      const ewStart = addDays(baseEnd, 1);
      const ewEnd = addMonths(ewStart, addedMonths);

      layers.push({
        kind: 'card_extended_warranty',
        providerName: `${paymentCard.nickname} (Extended Warranty)`,
        startDate: ewStart,
        endDate: ewEnd,
        coverageCapUsd: ew.maxPerClaimUsd,
        portalUrl: ew.portalUrl,
        phone: ew.phone,
        termsSummary: ew.termsSummary,
        requiredDocs:
          ew.requiredDocs.length > 0
            ? ew.requiredDocs
            : ['receipt', 'card_statement', 'warranty_terms'],
        alertsMuted: false,
      });
    }
  }

  return layers;
}

export const COVERAGE_KIND_LABELS: Record<CoverageLayerKind, string> = {
  merchant_return: 'Return Window',
  card_return_protection: 'Card Return Protection',
  card_purchase_protection: 'Card Purchase Protection',
  manufacturer_warranty: 'Manufacturer Warranty',
  third_party_warranty: '3rd-Party Plan',
  card_extended_warranty: 'Card Extended Warranty',
};

export const COVERAGE_KIND_SHORT: Record<CoverageLayerKind, string> = {
  merchant_return: 'Return',
  card_return_protection: 'Card Return',
  card_purchase_protection: 'Purchase Prot.',
  manufacturer_warranty: 'Manufacturer',
  third_party_warranty: '3rd-Party',
  card_extended_warranty: 'Card Extended',
};

export function isLayerActionable(
  item: Pick<ItemWithDetails, 'status'>,
  layer: CoverageLayer,
  todayIso: string
): boolean {
  if (item.status === 'returned' || item.status === 'replaced' || item.status === 'archived') {
    return false;
  }
  if (item.status === 'return_dismissed' && layer.kind === 'merchant_return') {
    return false;
  }
  if (item.status === 'return_pending_refund' && layer.kind === 'merchant_return') {
    return false;
  }
  if (layer.alertsMuted) return false;
  if (layer.snoozedUntil && layer.snoozedUntil > todayIso) return false;
  return true;
}

export interface ActionQueueEntry {
  item: ItemWithDetails;
  layer: CoverageLayer;
  daysRemaining: number;
}

export interface MissingInfoEntry {
  item: ItemWithDetails;
  missingCount: number;
  missingLabels: string[];
}

export interface ActionQueue {
  expiringSoon: ActionQueueEntry[]; // 0..7 days
  next30Days: ActionQueueEntry[]; // 8..30 days
  awaitingRefund: ItemWithDetails[];
  missingInfo: MissingInfoEntry[];
}

export function buildActionQueue(items: ItemWithDetails[], todayIso: string): ActionQueue {
  const expiringSoon: ActionQueueEntry[] = [];
  const next30Days: ActionQueueEntry[] = [];
  const awaitingRefund: ItemWithDetails[] = [];
  const missingInfo: MissingInfoEntry[] = [];

  for (const item of items) {
    if (item.status === 'return_pending_refund') {
      awaitingRefund.push(item);
    }

    if (item.status !== 'returned' && item.status !== 'replaced' && item.status !== 'archived') {
      const readiness = evaluateItemReadiness(item, item.coverageLayers, item.attachments, todayIso);
      if (readiness.missingLabels.length > 0) {
        missingInfo.push({
          item,
          missingCount: readiness.missingLabels.length,
          missingLabels: readiness.missingLabels,
        });
      }
    }

    for (const layer of item.coverageLayers) {
      if (!isLayerActionable(item, layer, todayIso)) continue;
      const daysRemaining = diffDays(todayIso, layer.endDate);
      if (daysRemaining >= 0 && daysRemaining <= 7) {
        expiringSoon.push({ item, layer, daysRemaining });
      } else if (daysRemaining > 7 && daysRemaining <= 30) {
        next30Days.push({ item, layer, daysRemaining });
      }
    }
  }

  expiringSoon.sort((a, b) => a.daysRemaining - b.daysRemaining);
  next30Days.sort((a, b) => a.daysRemaining - b.daysRemaining);
  awaitingRefund.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  missingInfo.sort((a, b) => b.missingCount - a.missingCount);

  return { expiringSoon, next30Days, awaitingRefund, missingInfo };
}
