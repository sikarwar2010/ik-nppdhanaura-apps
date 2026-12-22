export const IMPORT_STATUSES = [
  "UPLOADED",
  "VALIDATING",
  "READY",
  "PROCESSING",
  "COMPLETED",
  "PARTIAL",
  "FAILED",
  "CANCELLED",
] as const

export type ImportJobStatus = (typeof IMPORT_STATUSES)[number]

export type DuplicateStrategy = "SKIP" | "UPDATE"

export type ImportErrorRow = {
  id: string
  rowNumber: number
  surveyId: string | null
  field: string | null
  message: string
  severity: string
}

export type ImportJob = {
  id: string
  fileName: string
  fileSize: number
  status: ImportJobStatus | string
  mappingPreset: string | null
  duplicateStrategy: DuplicateStrategy | string
  totalRows: number
  processedRows: number
  successRows: number
  failedRows: number
  skippedRows: number
  insertedRows: number
  updatedRows: number
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  createdBy?: { id: string; name: string; email: string } | null
  errors?: ImportErrorRow[]
  columnMapping?: {
    unmappedColumns?: string[]
    storedExtraFields?: string[]
    emptyRows?: number
    duplicateRows?: number
    summary?: ImportCounts & { removed: number }
    wards?: ImportWard[]
  } | null
}

export type ImportCounts = {
  found: number
  emptyRows: number
  inserted: number
  updated: number
  unchanged: number
  skipped: number
  rejected: number
  duplicatesInFile: number
  alreadyInPortal: number
  ownerFromRegisteredColumn: number
  ownerMissing: number
  mobileMissing: number
  warnings: number
  shopAreaOutsideFloors: number
  vacantPlotsAsCommercial: number
}

export type ImportWard = {
  wardId: string
  wardNumber: number
  rowsInFile: number
  propertiesBefore: number
  propertiesAfter: number
}

export type DryRun = {
  jobId: string
  fileName: string
  sheet: string
  headerRowNumber: number
  columns: Array<{ header: string; field: string | null }>
  counts: ImportCounts
  wards: ImportWard[]
  changedFields: Array<{ field: string; count: number }>
  issues: Array<Omit<ImportErrorRow, "id">>
  issuesTotal: number
  notInFile: {
    total: number
    willBeRemoved: number
    sample: Array<{ surveyId: string; willBeRemoved: boolean }>
  }
}

export type ImportListMeta = {
  page: number
  pageSize: number
  total: number
  totalPages: number
}
