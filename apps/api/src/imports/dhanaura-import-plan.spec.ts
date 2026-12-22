import ExcelJS from "exceljs"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  parseDhanauraRow,
  readCellDisplay,
  readRowStrings,
  resolveWorkbookLayout,
  type ParsedDhanauraRow,
} from "./dhanaura-gis-map"
import {
  planDhanauraImport,
  type DhanauraImportPlan,
  type ExistingSurvey,
  type PlanInput,
} from "./dhanaura-import-plan"

const WARD_11 = { id: "ward-11", number: 11 }
const WARD_12 = { id: "ward-12", number: 12 }

function parsed(overrides: Partial<ParsedDhanauraRow> = {}): ParsedDhanauraRow {
  const house = overrides.newHouseNo ?? "12"
  return {
    empty: false,
    errors: [],
    houseKey: house,
    usesNewHouse: true,
    oldHouseNo: "4",
    newHouseNo: house,
    wardNumber: 11,
    locality: "",
    ownerName: "राम कुमार",
    ownerFatherName: "मोहन लाल",
    ownerSource: "current",
    mobile: "9876543210",
    propertyType: "आवासीय",
    buildingType: "आरसीसी",
    yearOfConstruction: "10",
    roadType: "आरसीसी",
    roadWidthMeters: "10",
    taxRateZone: null,
    plotAreaSqFt: 1200,
    totalBuiltUpAreaSqFt: 900,
    waterSourceType: "समरसेबिल",
    floors: [
      {
        floorLabel: "Ground Floor",
        areaSqFt: 900,
        buildingType: "आरसीसी",
        sortOrder: 0,
        rawSegment: "Ground Floor - 900 SqFt",
      },
    ],
    sourceExtras: { importLayout: "dhanaura-gis", serialNo: "1" },
    ...overrides,
  }
}

function plan(
  rows: ParsedDhanauraRow[],
  existing: ExistingSurvey[] = [],
  strategy: PlanInput["strategy"] = "UPDATE"
): DhanauraImportPlan {
  return planDhanauraImport({
    rows: rows.map((row, index) => ({ rowNumber: index + 3, parsed: row })),
    wards: [WARD_11, WARD_12],
    existing,
    ulbCode: "249044",
    strategy,
  })
}

/** The record the database would hold after a plan's inserts. */
function saved(
  result: DhanauraImportPlan,
  overrides: Partial<ExistingSurvey> = {}
): ExistingSurvey[] {
  return result.rows.flatMap((row, index) => {
    if (row.action !== "INSERT") return []
    const { data } = row
    return [
      {
        id: `s${index}`,
        surveyId: data.surveyId,
        wardId: row.wardId,
        status: "ACTIVE",
        deletedAt: null,
        ownerName: data.ownerName ?? null,
        ownerFatherName: data.ownerFatherName ?? null,
        mobile: data.mobile ?? null,
        houseNo: data.houseNo ?? null,
        presentHouseNo: data.presentHouseNo ?? null,
        locality: data.locality ?? null,
        propertyType: data.propertyType ?? null,
        yearOfConstruction: data.yearOfConstruction ?? null,
        roadType: data.roadType ?? null,
        taxRateZone: data.taxRateZone ?? null,
        parcelNo: data.parcelNo ?? null,
        propertyNo: data.propertyNo ?? null,
        // Decimal(14,4) columns come back as decimals, not numbers.
        plotAreaSqFt:
          data.plotAreaSqFt == null ? null : data.plotAreaSqFt.toFixed(4),
        totalBuiltUpAreaSqFt:
          data.totalBuiltUpAreaSqFt == null
            ? null
            : data.totalBuiltUpAreaSqFt.toFixed(4),
        hasMunicipalWaterSupply: data.hasMunicipalWaterSupply ?? null,
        waterSourceType: data.waterSourceType ?? null,
        floorsRaw: data.floorsRaw ?? null,
        // JSONB does not keep key order.
        sourceExtras: Object.fromEntries(
          Object.entries(data.sourceExtras).reverse()
        ) as ExistingSurvey["sourceExtras"],
        importJobId: "job-1",
        createdById: null,
        updatedById: null,
        hasLedger: false,
        ...overrides,
      },
    ]
  })
}

describe("planDhanauraImport", () => {
  it("inserts new properties with a padded, stable identity", () => {
    const result = plan([parsed({ newHouseNo: "007" }), parsed()])
    expect(result.counts).toMatchObject({ found: 2, inserted: 2, rejected: 0 })
    expect(result.rows[0]).toMatchObject({
      action: "INSERT",
      data: {
        surveyId: "249044-011-000007-001-R",
        parcelNo: "000007",
        propertyNo: "001",
        presentHouseNo: "007",
      },
    })
  })

  it("importing the same file again changes nothing", () => {
    const rows = [parsed(), parsed({ newHouseNo: "13" })]
    const again = plan(rows, saved(plan(rows)))
    expect(again.counts).toMatchObject({
      found: 2,
      inserted: 0,
      updated: 0,
      unchanged: 2,
      alreadyInPortal: 2,
    })
    expect(again.notInFile).toEqual([])
  })

  it("rejects a repeated house number and says where it was first used", () => {
    const result = plan([parsed(), parsed()])
    expect(result.counts).toMatchObject({ inserted: 1, rejected: 1, duplicatesInFile: 1 })
    expect(result.issues[0]).toMatchObject({
      rowNumber: 4,
      severity: "error",
      message: expect.stringContaining("first used on row 3"),
    })
  })

  it("a blank cell never erases a saved value", () => {
    const existing = saved(plan([parsed()]))
    const result = plan(
      [
        parsed({
          ownerName: "",
          ownerFatherName: "",
          ownerSource: "none",
          mobile: "",
          oldHouseNo: "",
          yearOfConstruction: "",
          roadType: "",
          plotAreaSqFt: undefined,
          totalBuiltUpAreaSqFt: undefined,
          waterSourceType: null,
          floors: [],
        }),
      ],
      existing
    )
    expect(result.counts).toMatchObject({ unchanged: 1, updated: 0 })
  })

  it("updates only what differs and keeps the saved floors otherwise", () => {
    const existing = saved(plan([parsed()]))
    const result = plan([parsed({ mobile: "9123456780" })], existing)
    expect(result.rows[0]).toMatchObject({
      action: "UPDATE",
      floors: null,
      changes: [{ field: "mobile", old: "9876543210", new: "9123456780" }],
    })
  })

  it("the registered-owner column fills a missing name but never replaces one", () => {
    const row = parsed({ ownerName: "वनीता वर्मा", ownerSource: "registered" })
    const blank = saved(plan([row]), { ownerName: null, ownerFatherName: null })
    expect(plan([row], blank).rows[0]).toMatchObject({
      action: "UPDATE",
      data: { ownerName: "वनीता वर्मा" },
    })
    const corrected = saved(plan([row]), { ownerName: "Corrected by staff" })
    expect(plan([row], corrected).counts).toMatchObject({ unchanged: 1 })
    expect(plan([row]).counts.ownerFromRegisteredColumn).toBe(1)
  })

  it("keeps a saved tax road zone", () => {
    const existing = saved(plan([parsed()]), {
      taxRateZone: "RATE ZONE 3 (12 Meters And Upto 24 Meters)",
    })
    expect(plan([parsed()], existing).counts.unchanged).toBe(1)
  })

  it("SKIP leaves existing properties alone", () => {
    const existing = saved(plan([parsed()]))
    const result = plan([parsed({ mobile: "9123456780" })], existing, "SKIP")
    expect(result.counts).toMatchObject({ skipped: 1, updated: 0 })
  })

  it("restores a deleted property instead of creating a second one", () => {
    const existing = saved(plan([parsed()]), {
      status: "DELETED",
      deletedAt: new Date(),
    })
    const result = plan([parsed()], existing)
    expect(result.counts.inserted).toBe(0)
    expect(result.rows[0]).toMatchObject({ action: "UPDATE", revived: true })
  })

  it("warns before an import overwrites what staff edited", () => {
    const existing = saved(plan([parsed()]), {
      updatedById: "clerk-1",
      mobile: "9000000001",
    })
    const result = plan([parsed()], existing)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ field: "staffEdit", severity: "warning" })
    )
  })

  it("never offers to remove a property with tax records or made by staff", () => {
    const [a, b, c, d] = [
      saved(plan([parsed({ newHouseNo: "20" })]), { id: "ledger", hasLedger: true })[0]!,
      saved(plan([parsed({ newHouseNo: "21" })]), { id: "staff", createdById: "clerk", importJobId: null })[0]!,
      saved(plan([parsed({ newHouseNo: "22" })]), { id: "edited", updatedById: "clerk" })[0]!,
      saved(plan([parsed({ newHouseNo: "23" })]), { id: "import-only" })[0]!,
    ]
    const result = plan([parsed()], [a, b, c, d])
    expect(result.notInFile.filter((row) => row.removable).map((row) => row.id)).toEqual(["import-only"])
    expect(result.notInFile).toHaveLength(4)
  })

  it("leaves other wards out of the comparison", () => {
    const other = saved(plan([parsed({ wardNumber: 12 })]))
    const result = plan([parsed()], other)
    expect(result.counts.inserted).toBe(1)
    expect(result.notInFile).toEqual([])
    expect(result.wards.map((ward) => ward.wardNumber)).toEqual([11])
  })
})

describe("Ward 11 workbook", () => {
  it("reads every consumer name the file holds", async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(
      readFileSync(
        join(__dirname, "../../../../fixtures/gis/ward-11-gis.xlsx")
      ) as unknown as ExcelJS.Buffer
    )
    const layout = resolveWorkbookLayout(workbook)!
    expect(layout.registeredOwnerColumn).toBe(true)
    // Every column in the sheet has a destination.
    expect(layout.unmappedColumns).toEqual([])
    const rows: PlanInput["rows"] = []
    for (let n = layout.headerRowNumber + 1; n <= layout.sheet.rowCount; n++) {
      rows.push({
        rowNumber: n,
        parsed: parseDhanauraRow(
          readRowStrings(layout.sheet.getRow(n), layout.columnCount),
          layout.dhanauraMap!,
          layout.sheetWardNumber,
          { registeredOwnerColumn: layout.registeredOwnerColumn }
        ),
      })
    }
    const result = planDhanauraImport({
      rows,
      wards: [WARD_11],
      existing: [],
      ulbCode: "249044",
      strategy: "UPDATE",
    })
    expect(result.counts).toMatchObject({
      found: 1390,
      inserted: 1384,
      rejected: 6,
      duplicatesInFile: 0,
      ownerMissing: 0,
    })
    expect(result.counts.ownerFromRegisteredColumn).toBeGreaterThan(400)
    const again = planDhanauraImport({
      rows,
      wards: [WARD_11],
      existing: saved(result),
      ulbCode: "249044",
      strategy: "UPDATE",
    })
    expect(again.counts).toMatchObject({ inserted: 0, updated: 0, unchanged: 1384 })
  })

  it("calculates same-row subtraction, as used for vacant plot area", () => {
    const sheet = new ExcelJS.Workbook().addWorksheet("s")
    sheet.getCell("L3").value = 1800
    sheet.getCell("BI3").value = 1600
    sheet.getCell("M3").value = { formula: "L3-BI3" }
    expect(readCellDisplay(sheet.getCell("M3"))).toBe("200")
  })
})
