import { Type } from "class-transformer"
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator"

const MONEY = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

export class CollectionListQueryDto {
  @IsString()
  @MinLength(1)
  assessmentYearId!: string

  @IsOptional()
  @IsString()
  wardId?: string

  @IsOptional()
  @IsString()
  search?: string

  @IsOptional()
  @IsString()
  receiptNumber?: string

  @IsOptional()
  @IsIn(["UNPAID", "PARTIAL", "PAID", "PENDING"])
  status?: "UNPAID" | "PARTIAL" | "PAID" | "PENDING"

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateFrom?: string

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateTo?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number

  @IsOptional()
  @IsIn(["surveyId", "ownerName", "outstanding"])
  sortBy?: "surveyId" | "ownerName" | "outstanding"

  @IsOptional()
  @IsIn(["asc", "desc"])
  sortOrder?: "asc" | "desc"
}

const TAX_KINDS = ["PROPERTY_TAX", "WATER_TAX", "COMBINED"] as const

/** How much of the amount goes to each tax. Must add up exactly to the amount. */
export class TaxPartsDto {
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  propertyTax?: string

  @IsOptional()
  @IsString()
  @Matches(MONEY)
  waterTax?: string

  @IsOptional()
  @IsString()
  @Matches(MONEY)
  drainageTax?: string

  @IsOptional()
  @IsString()
  @Matches(MONEY)
  charges?: string

  @IsOptional()
  @IsString()
  @Matches(MONEY)
  historical?: string
}

export class CollectTaxDto {
  @IsString()
  @MinLength(1)
  surveyId!: string

  @IsString()
  @MinLength(1)
  assessmentYearId!: string

  @IsString()
  @Matches(MONEY)
  amount!: string

  @IsOptional()
  @IsIn(TAX_KINDS)
  taxKind?: (typeof TAX_KINDS)[number]

  @IsOptional()
  @ValidateNested()
  @Type(() => TaxPartsDto)
  parts?: TaxPartsDto

  @IsIn(["CASH", "CHEQUE", "DD", "UPI_MANUAL", "OTHER"])
  paymentMode!: "CASH" | "CHEQUE" | "DD" | "UPI_MANUAL" | "OTHER"

  @IsOptional()
  @IsString()
  @Matches(DAY)
  paymentDate?: string

  /** HH:mm in IST. Optional; see collectionInstant. */
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  paymentTime?: string

  @IsOptional()
  @IsString()
  reference?: string

  @IsOptional()
  @IsString()
  remarks?: string

  @IsOptional()
  @IsString()
  counterCode?: string

  @IsOptional()
  @IsString()
  @MinLength(8)
  idempotencyKey?: string
}

export class ReceiptListQueryDto {
  @IsOptional()
  @IsString()
  search?: string

  @IsOptional()
  @IsString()
  receiptNumber?: string

  @IsOptional()
  @IsString()
  assessmentYearId?: string

  @IsOptional()
  @IsIn(["SUCCESS", "PENDING", "FAILED", "CANCELLED", "REFUNDED"])
  status?: string

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateFrom?: string

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateTo?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number
}

export class CollectionPreviewDto {
  @IsString()
  @MinLength(1)
  surveyId!: string

  @IsString()
  @MinLength(1)
  assessmentYearId!: string

  @IsString()
  @Matches(MONEY)
  amount!: string

  @IsOptional()
  @IsIn(TAX_KINDS)
  taxKind?: (typeof TAX_KINDS)[number]

  @IsOptional()
  @ValidateNested()
  @Type(() => TaxPartsDto)
  parts?: TaxPartsDto
}

export class LedgerQueryDto {
  @IsString()
  @MinLength(1)
  surveyId!: string

  @IsOptional()
  @IsString()
  assessmentYearId?: string

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateFrom?: string

  @IsOptional()
  @IsString()
  @Matches(DAY)
  dateTo?: string

  @IsOptional()
  @IsIn(["propertyTax", "waterTax", "drainageTax", "penalty", "interest"])
  category?: "propertyTax" | "waterTax" | "drainageTax" | "penalty" | "interest"

  @IsOptional()
  @IsIn(["POSTED", "REVERSED", "PENDING", "UNVERIFIED"])
  status?: "POSTED" | "REVERSED" | "PENDING" | "UNVERIFIED"
}

export class ReceiptCopyQueryDto {
  @IsOptional()
  @IsIn(["both", "consumer", "office"])
  copy?: "both" | "consumer" | "office"
}

export class YearEndQueryDto {
  @IsString()
  @MinLength(1)
  assessmentYearId!: string
}

export class YearEndCloseDto {
  @IsString()
  @MinLength(1)
  assessmentYearId!: string

  @IsString()
  @MinLength(5)
  reason!: string

  @IsOptional()
  @IsBoolean()
  acknowledgeIssues?: boolean
}

export class CancelPendingDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string
}
