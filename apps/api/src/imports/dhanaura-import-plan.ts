import type { DuplicateStrategy, Prisma } from "@prisma/client"

import { computeDataQuality } from "../surveys/floors.util"
import {
  decideDhanauraMatch,
  decideImportedTaxRateZone,
  importErrorMessage,
  importErrorSurveyId,
  mergeDhanauraSourceExtras,
  normalizeHouseKey,
  readImportLayout,
  surveyIdForHouse,
  type HouseMatch,
  type ParsedDhanauraRow,
} from "./dhanaura-gis-map"

/**
 * Decides what a ward workbook would do to the property records, without
 * touching the database. The dry-run report and the real import use this same
 * plan, so the report cannot promise something the import does not do.
 */

export type ExistingSurvey = {
  id: string
  surveyId: string
  wardId: string
  status: string
  deletedAt: Date | null
  ownerName: string | null
  ownerFatherName: string | null
  mobile: string | null
  houseNo: string | null
  presentHouseNo: string | null
  locality: string | null
  propertyType: string | null
  yearOfConstruction: string | null
  roadType: string | null
  taxRateZone: string | null
  parcelNo: string | null
  propertyNo: string | null
  plotAreaSqFt: { toString(): string } | null
  totalBuiltUpAreaSqFt: { toString(): string } | null
  hasMunicipalWaterSupply: boolean | null
  waterSourceType: string | null
  floorsRaw: string | null
  sourceExtras: Prisma.JsonValue
  importJobId: string | null
  createdById: string | null
  /** Set only when a staff member edits the property in the portal. */
  updatedById: string | null
  /** Published demands or payments exist, so the property must not disappear. */
  hasLedger: boolean
}

export type PlannedFloor = {
  floorLabel: string
  areaSqFt: number
  buildingType: string | null
  sortOrder: number
  rawSegment: string
}

/** Columns this importer writes. */
export type SurveyWrite = {
  surveyId?: string
  parcelNo?: string
  propertyNo?: string
  ownerName?: string
  ownerFatherName?: string
  mobile?: string
  houseNo?: string
  presentHouseNo?: string
  locality?: string
  propertyType?: string
  yearOfConstruction?: string
  roadType?: string
  taxRateZone?: string
  plotAreaSqFt?: number
  totalBuiltUpAreaSqFt?: number
  hasMunicipalWaterSupply?: boolean
  waterSourceType?: string
  floorsRaw?: string
  sourceExtras: Record<string, unknown>
}

export type DataQuality = ReturnType<typeof computeDataQuality>

export type FieldChange = { field: string; old: string | null; new: string | null }

export type PlannedRow =
  | {
      action: "INSERT"
      rowNumber: number
      wardId: string
      data: SurveyWrite & { surveyId: string }
      floors: PlannedFloor[]
      dataQualityStatus: DataQuality
    }
  | {
      action: "UPDATE"
      rowNumber: number
      wardId: string
      id: string
      data: SurveyWrite
      /** Null keeps the saved floors. */
      floors: PlannedFloor[] | null
      dataQualityStatus: DataQuality
      changes: FieldChange[]
      revived: boolean
    }
  | { action: "UNCHANGED" | "SKIP"; rowNumber: number; wardId: string; id: string }

export type ImportIssue = {
  rowNumber: number
  surveyId: string | null
  field: string
  message: string
  severity: "error" | "warning"
}

export type DhanauraImportPlan = {
  rows: PlannedRow[]
  issues: ImportIssue[]
  counts: {
    /** Rows that hold any data. */
    found: number
    emptyRows: number
    inserted: number
    updated: number
    unchanged: number
    skipped: number
    rejected: number
    /** Rows repeating a house number already used higher in the same file. */
    duplicatesInFile: number
    /** Rows whose property was already in the portal. */
    alreadyInPortal: number
    ownerFromRegisteredColumn: number
    ownerMissing: number
    mobileMissing: number
    warnings: number
    /** Shop area is stored but is not one of the floors the tax is worked out on. */
    shopAreaOutsideFloors: number
    /** Plots with no building whose use is written "non-residential". */
    vacantPlotsAsCommercial: number
  }
  wards: Array<{
    wardId: string
    wardNumber: number
    rowsInFile: number
    propertiesBefore: number
    propertiesAfter: number
  }>
  /** In the portal for a ward in this file, but not in the file. */
  notInFile: Array<{ id: string; surveyId: string; removable: boolean }>
}

export type PlanInput = {
  rows: Array<{ rowNumber: number; parsed: ParsedDhanauraRow }>
  wards: Array<{ id: string; number: number }>
  /** Every property in the wards concerned, plus any holding a generated ID. */
  existing: ExistingSurvey[]
  ulbCode: string
  strategy: DuplicateStrategy
}

const COMPARED: Array<keyof SurveyWrite & keyof ExistingSurvey> = [
  "surveyId",
  "parcelNo",
  "propertyNo",
  "ownerName",
  "ownerFatherName",
  "mobile",
  "houseNo",
  "presentHouseNo",
  "locality",
  "propertyType",
  "yearOfConstruction",
  "roadType",
  "taxRateZone",
  "plotAreaSqFt",
  "totalBuiltUpAreaSqFt",
  "hasMunicipalWaterSupply",
  "waterSourceType",
  "floorsRaw",
]

const NUMERIC = new Set<string>(["plotAreaSqFt", "totalBuiltUpAreaSqFt"])

function asText(field: string, value: unknown): string | null {
  if (value == null || value === "") return null
  if (NUMERIC.has(field)) return String(Number(String(value)))
  return String(value)
}

/** Key order must not make two equal JSON objects look different. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(row[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value ?? null)
}

function isLive(row: ExistingSurvey): boolean {
  return row.deletedAt == null && row.status !== "DELETED"
}

/**
 * What an existing property would receive. A blank cell is "not recorded", so
 * it never erases a value that is already saved.
 */
function updateData(
  write: SurveyWrite,
  existing: ExistingSurvey,
  parsed: ParsedDhanauraRow,
  replaceSurveyId: boolean
): SurveyWrite {
  const data: SurveyWrite = {
    ...write,
    sourceExtras: mergeDhanauraSourceExtras(
      existing.sourceExtras,
      parsed.sourceExtras
    ),
  }
  if (!replaceSurveyId) {
    delete data.surveyId
    delete data.parcelNo
    delete data.propertyNo
  }
  // The registered-owner column fills a missing name. It never replaces one
  // that staff, or an earlier "new owner" entry, already recorded.
  if (parsed.ownerSource === "registered" && existing.ownerName?.trim()) {
    delete data.ownerName
    delete data.ownerFatherName
  }
  if (existing.taxRateZone?.trim()) delete data.taxRateZone
  return data
}

export function planDhanauraImport(input: PlanInput): DhanauraImportPlan {
  const wardByNumber = new Map(input.wards.map((ward) => [ward.number, ward]))
  const bySurveyId = new Map(input.existing.map((row) => [row.surveyId, row]))
  const byId = new Map(input.existing.map((row) => [row.id, row]))
  const byHouse = new Map<string, ExistingSurvey[]>()
  for (const row of input.existing) {
    const house = normalizeHouseKey(row.presentHouseNo ?? "")
    if (!house) continue
    const key = `${row.wardId}:${house}`
    byHouse.set(key, [...(byHouse.get(key) ?? []), row])
  }

  const rows: PlannedRow[] = []
  const issues: ImportIssue[] = []
  const counts: DhanauraImportPlan["counts"] = {
    found: 0,
    emptyRows: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    rejected: 0,
    duplicatesInFile: 0,
    alreadyInPortal: 0,
    ownerFromRegisteredColumn: 0,
    ownerMissing: 0,
    mobileMissing: 0,
    warnings: 0,
    shopAreaOutsideFloors: 0,
    vacantPlotsAsCommercial: 0,
  }
  const seenIdentity = new Map<string, number>()
  const plannedIds = new Set<string>()
  const touched = new Set<string>()
  const rowsPerWard = new Map<number, number>()

  const toMatch = (row: ExistingSurvey): HouseMatch => ({
    id: row.id,
    presentHouseNo: row.presentHouseNo,
    houseNo: row.houseNo,
    surveyId: row.surveyId,
    parcelNo: row.parcelNo,
    importLayout: readImportLayout(row.sourceExtras),
  })

  for (const { rowNumber, parsed } of input.rows) {
    if (parsed.empty) {
      counts.emptyRows++
      continue
    }
    counts.found++
    const note = (
      field: string,
      message: string,
      severity: ImportIssue["severity"]
    ) => {
      const surveyId = importErrorSurveyId({
        ulbCode: input.ulbCode,
        wardNumber: parsed.wardNumber,
        houseKey: parsed.houseKey,
        propertyType: parsed.propertyType,
      })
      issues.push({
        rowNumber,
        surveyId,
        field,
        message: importErrorMessage(parsed.houseKey, surveyId, message),
        severity,
      })
      if (severity === "warning") counts.warnings++
    }
    const reject = (problems: Array<{ field: string; message: string }>) => {
      counts.rejected++
      for (const problem of problems) {
        note(problem.field, problem.message, "error")
      }
    }

    if (parsed.wardNumber != null) {
      rowsPerWard.set(
        parsed.wardNumber,
        (rowsPerWard.get(parsed.wardNumber) ?? 0) + 1
      )
    }
    if (parsed.errors.length > 0 || parsed.wardNumber == null) {
      reject(
        parsed.errors.length > 0
          ? parsed.errors
          : [{ field: "wardNumber", message: "Ward number is required" }]
      )
      continue
    }
    const ward = wardByNumber.get(parsed.wardNumber)
    if (!ward) {
      reject([
        {
          field: "wardNumber",
          message: `Ward not found for ${parsed.wardNumber}`,
        },
      ])
      continue
    }

    const identity = surveyIdForHouse({
      ulbCode: input.ulbCode,
      wardNumber: ward.number,
      houseKey: parsed.houseKey,
      propertyType: parsed.propertyType,
    })
    const identityKey = `${ward.id}:${identity.parcelNo}:${identity.propertyNo}`
    const firstRow = seenIdentity.get(identityKey)
    if (firstRow !== undefined) {
      counts.duplicatesInFile++
      reject([
        {
          field: "houseNo",
          message: `Duplicate house number in this file (first used on row ${firstRow})`,
        },
      ])
      continue
    }
    seenIdentity.set(identityKey, rowNumber)

    const matches = byHouse.get(`${ward.id}:${parsed.newHouseNo}`) ?? []
    const idHit = bySurveyId.get(identity.surveyId)
    const decision = decideDhanauraMatch({
      matches: matches.map(toMatch),
      surveyIdHit: idHit ? toMatch(idHit) : null,
      houseKey: parsed.houseKey,
      usesNewHouse: true,
      parcelNo: identity.parcelNo,
    })
    if (decision.kind === "error") {
      reject([{ field: "houseNo", message: decision.message }])
      continue
    }
    const existing =
      decision.kind === "existing" ? byId.get(decision.id) : undefined

    const zone = decideImportedTaxRateZone({
      roadWidth: parsed.roadWidthMeters,
      existingTaxRateZone: existing?.taxRateZone ?? null,
    })
    if (zone.kind === "error") {
      reject([{ field: zone.field, message: zone.message }])
      continue
    }

    const floorsRaw =
      parsed.floors.length > 0
        ? parsed.floors
            .map((floor) => `${floor.floorLabel} - ${floor.areaSqFt} SqFt`)
            .join(", ")
        : undefined
    const write: SurveyWrite & { surveyId: string } = {
      surveyId: identity.surveyId,
      parcelNo: identity.parcelNo,
      propertyNo: identity.propertyNo,
      ownerName: parsed.ownerName || undefined,
      ownerFatherName: parsed.ownerFatherName || undefined,
      mobile: parsed.mobile || undefined,
      houseNo: parsed.oldHouseNo || undefined,
      presentHouseNo: parsed.newHouseNo || undefined,
      locality: parsed.locality || undefined,
      propertyType: parsed.propertyType || undefined,
      yearOfConstruction: parsed.yearOfConstruction || undefined,
      roadType: parsed.roadType || undefined,
      taxRateZone: zone.kind === "set" ? zone.taxRateZone : undefined,
      plotAreaSqFt: parsed.plotAreaSqFt,
      totalBuiltUpAreaSqFt: parsed.totalBuiltUpAreaSqFt,
      hasMunicipalWaterSupply: parsed.hasMunicipalWaterSupply,
      waterSourceType: parsed.waterSourceType ?? undefined,
      floorsRaw,
      sourceExtras: parsed.sourceExtras,
    }
    const floors: PlannedFloor[] = parsed.floors.map((floor) => ({
      floorLabel: floor.floorLabel,
      areaSqFt: floor.areaSqFt,
      buildingType: floor.buildingType,
      sortOrder: floor.sortOrder,
      rawSegment: floor.rawSegment,
    }))

    // Facts about the file itself, whatever happens to the row.
    if (!parsed.ownerName) counts.ownerMissing++
    else if (parsed.ownerSource === "registered") {
      counts.ownerFromRegisteredColumn++
    }
    if (!parsed.mobile) counts.mobileMissing++
    else if (!/^[6-9]\d{9}$/.test(parsed.mobile)) {
      note(
        "mobile",
        `Mobile number "${parsed.mobile}" is not a 10-digit Indian mobile number. It is saved as written.`,
        "warning"
      )
    }
    if (Number(parsed.sourceExtras.shopAreaSqFt ?? 0) > 0) {
      counts.shopAreaOutsideFloors++
    }
    if (identity.gisUseCode === "C" && parsed.totalBuiltUpAreaSqFt === 0) {
      counts.vacantPlotsAsCommercial++
    }
    if (zone.kind === "keep" && zone.warning) {
      note("roadWidthMeters", zone.warning, "warning")
    }

    if (!existing || decision.kind !== "existing") {
      if (plannedIds.has(identity.surveyId)) {
        reject([
          {
            field: "houseNo",
            message: "Survey Id already belongs to a different house number",
          },
        ])
        continue
      }
      plannedIds.add(identity.surveyId)
      counts.inserted++
      rows.push({
        action: "INSERT",
        rowNumber,
        wardId: ward.id,
        data: write,
        floors,
        dataQualityStatus: computeDataQuality(write),
      })
      continue
    }

    touched.add(existing.id)
    counts.alreadyInPortal++
    const revived = !isLive(existing)
    if (input.strategy === "SKIP" && !revived) {
      counts.skipped++
      rows.push({ action: "SKIP", rowNumber, wardId: ward.id, id: existing.id })
      continue
    }

    const data = updateData(write, existing, parsed, decision.replaceSurveyId)
    const changes: FieldChange[] = []
    for (const field of COMPARED) {
      if (data[field] === undefined) continue
      const before = asText(field, existing[field])
      const after = asText(field, data[field])
      if (before !== after) changes.push({ field, old: before, new: after })
    }
    const extrasChanged =
      stableJson(existing.sourceExtras) !== stableJson(data.sourceExtras)
    if (changes.length === 0 && !extrasChanged && !revived) {
      counts.unchanged++
      rows.push({
        action: "UNCHANGED",
        rowNumber,
        wardId: ward.id,
        id: existing.id,
      })
      continue
    }

    const idChange = changes.find((change) => change.field === "surveyId")
    if (idChange && existing.hasLedger) {
      note(
        "propertyType",
        `Property ID changes from ${idChange.old} to ${idChange.new} because the property type changed. Its demands, payments and receipts stay attached.`,
        "warning"
      )
    }
    if (existing.updatedById && changes.length > 0) {
      note(
        "staffEdit",
        `Edited in the portal by staff. This import changes: ${changes.map((change) => change.field).join(", ")}.`,
        "warning"
      )
    }
    counts.updated++
    rows.push({
      action: "UPDATE",
      rowNumber,
      wardId: ward.id,
      id: existing.id,
      data,
      floors: changes.some((change) => change.field === "floorsRaw")
        ? floors
        : null,
      dataQualityStatus: computeDataQuality({
        mobile: data.mobile ?? existing.mobile,
        propertyNo: data.propertyNo ?? existing.propertyNo,
        parcelNo: data.parcelNo ?? existing.parcelNo,
        plotAreaSqFt:
          data.plotAreaSqFt ??
          (existing.plotAreaSqFt ? Number(existing.plotAreaSqFt) : null),
        totalBuiltUpAreaSqFt:
          data.totalBuiltUpAreaSqFt ??
          (existing.totalBuiltUpAreaSqFt
            ? Number(existing.totalBuiltUpAreaSqFt)
            : null),
      }),
      changes,
      revived,
    })
  }

  const fileWardIds = new Set(
    [...rowsPerWard.keys()].flatMap((number) => wardByNumber.get(number)?.id ?? [])
  )
  return {
    rows,
    issues,
    counts,
    wards: input.wards
      .filter((ward) => fileWardIds.has(ward.id))
      .sort((a, b) => a.number - b.number)
      .map((ward) => {
        const before = input.existing.filter(
          (row) => row.wardId === ward.id && isLive(row)
        ).length
        const added = rows.filter(
          (row) =>
            row.wardId === ward.id &&
            (row.action === "INSERT" || (row.action === "UPDATE" && row.revived))
        ).length
        return {
          wardId: ward.id,
          wardNumber: ward.number,
          rowsInFile: rowsPerWard.get(ward.number) ?? 0,
          propertiesBefore: before,
          propertiesAfter: before + added,
        }
      }),
    notInFile: input.existing
      .filter(
        (row) => fileWardIds.has(row.wardId) && isLive(row) && !touched.has(row.id)
      )
      .map((row) => ({
        id: row.id,
        surveyId: row.surveyId,
        // Only a row an earlier import created, that nobody has used since.
        removable:
          !row.hasLedger &&
          row.importJobId != null &&
          row.createdById == null &&
          row.updatedById == null,
      })),
  }
}
