export type Kind = 'package' | 'flight' | 'stay' | 'cruise';
export type Flexibility = 'exact' | '3' | '7' | 'month';
export type Channel = 'packager' | 'consolidator' | 'resort_direct' | 'cruise_line';
export type InquiryStatus = 'new' | 'quoted' | 'booked' | 'closed';

export interface TripRequest {
  kind: Kind;
  origin?: string;          // IATA airport code, e.g. TPA
  destination: string;      // IATA airport / area code, e.g. PUJ, CUN
  departDate: string;       // YYYY-MM-DD
  nights: number;
  adults: number;
  children: number;
  flexibility: Flexibility;
  international: boolean;
}

/** What a supplier connector returns, before Horizon's rules are applied. */
export interface SupplierQuote {
  supplier: string;
  supplierName: string;
  channel: Channel;
  isSample: boolean;
  enteredBy?: string;
  product: string;          // resort / ship / flight description
  roomOrFare?: string;
  departDate: string;
  nights: number;
  airUsd: number;
  landUsd: number;
  transfersUsd: number;
  taxesUsd: number;
  supplierTotalUsd: number; // what the customer pays the supplier
  netAirUsd?: number;       // consolidator net fare (standalone air only)
  landCommissionRate: number; // e.g. 0.15
  airCommissionRate: number;
  premiumCabin?: boolean;
  included: string[];
  notIncluded: string[];
}

/** A quote after normalization + Horizon's fee / markup / commission rules. */
export interface PricedOption extends SupplierQuote {
  commissionUsd: number;
  markupUsd: number;
  feesUsd: number;
  customerTotalUsd: number;
  horizonMarginUsd: number;
  needsAdvisorReview: boolean;
  rankNote?: string;
  observationId?: number;
}

export interface FlexResult {
  exact: PricedOption[];          // ranked, anchor
  bestExact?: PricedOption;
  bestFlexible?: PricedOption;    // only if it saves at least minSavingToShowUsd
  flexibleSavingUsd?: number;
  flexibleAnchorUsd?: number;   // same product's price on the exact dates
  flexibleChange?: string;        // plain English description of what changed
  allFlexible: PricedOption[];
  searchedDates: string[];
  anySample: boolean;
}

/** Horizon Circle customer account (never carries the password hash to the client). */
export interface Customer {
  id: number;
  createdAt: string;
  name: string;
  email: string;
  phone?: string | null;
  homeAirport?: string | null;
  birthday?: string | null;
  language: string;
  referralCode: string;
  referredBy?: number | null;
}

export type LedgerKind = 'earn' | 'redeem' | 'expire' | 'bonus' | 'referral' | 'adjust';

export interface LedgerEntry {
  id: number;
  createdAt: string;
  customerId: number;
  kind: LedgerKind;
  points: number;
  pointsRemaining?: number | null;
  spendUsd?: number | null;
  bookingId?: number | null;
  note?: string | null;
  expiresAt?: string | null;
}

export interface SavedSearch {
  id: number;
  createdAt: string;
  customerId: number;
  params: TripRequest;
  lastBestUsd?: number | null;
  lastCheckedAt?: string | null;
  lastAlertedUsd?: number | null;
}

/** One row of the desk CRM list: everything Olga and Jennifer work from. */
export interface CrmCustomer extends Customer {
  rollingSpendUsd: number;
  tierId: string;
  tierName: string;
  pointsBalance: number;
  pointsExpiringSoon: number;      // unspent points expiring within 60 days
  nextTierName?: string | null;
  nextTierGapUsd?: number | null;  // booked spend still needed to reach the next tier
  lastTripAt?: string | null;      // most recent credited booking
  dormant12mo: boolean;            // no credited trip in the last 12 months
}

export interface Inquiry {
  id: number;
  reference: string;
  createdAt: string;
  status: InquiryStatus;
  advisorId?: string | null;
  service: string;
  name: string;
  email: string;
  phone?: string | null;
  language: string;
  destination?: string | null;
  origin?: string | null;
  departDate?: string | null;
  returnDate?: string | null;
  adults: number;
  children: number;
  flexibility: Flexibility;
  notes?: string | null;
}
