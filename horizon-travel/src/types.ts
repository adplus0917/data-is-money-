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

export interface Customer {
  id: number; createdAt: string; email: string; name: string; phone?: string | null; language: string;
  birthday?: string | null; notes?: string | null; tags: string[]; source: string;
  referralCode: string; referredBy?: number | null; marketingOptIn: boolean;
}

export type BookingStatus = 'confirmed' | 'traveled' | 'cancelled';
export interface Booking {
  id: number; createdAt: string; inquiryId: number; customerId?: number | null; observationId?: number | null;
  supplier: string; supplierConfirmation?: string | null; product?: string | null;
  customerTotalUsd: number; horizonMarginUsd: number; registeredInResortProgram: boolean;
  status: BookingStatus; travelStartDate?: string | null; travelEndDate?: string | null; creditAppliedUsd: number;
}

export type LedgerKind = 'earn' | 'redeem' | 'referral' | 'escape' | 'escape_used' | 'adjust';
export interface LedgerEntry {
  id: number; createdAt: string; customerId: number; kind: LedgerKind; amountUsd: number;
  bookingId?: number | null; expiresAt?: string | null; note: string; actor: string;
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
  customerId?: number | null;
}
