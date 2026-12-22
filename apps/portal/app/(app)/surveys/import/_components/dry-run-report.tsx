"use client"

import { useQuery } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import type { ReactNode } from "react"

import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"

import { ErrorBlock, LoadingBlock, Notice } from "@/components/admin/admin-ui"
import { ApiError, api } from "@/lib/api"

import type { DryRun, ImportCounts, ImportJob, ImportWard } from "./types"

const n = (value: number) => value.toLocaleString("en-IN")

const FIELD_NAMES: Record<string, string> = {
  serialNo: "Serial number",
  oldHouseNo: "Old house number",
  newHouseNo: "New house number (identity)",
  previousOwnerName: "Registered owner",
  previousOwnerFatherName: "Registered owner's father/husband",
  ownerName: "New owner",
  ownerFatherName: "New owner's father/husband",
  mobile: "Mobile",
  propertyTitle: "Property title",
  propertyType: "Property type",
  buildingType: "Construction type",
  plotAreaSqFt: "Plot area",
  vacantPlotArea: "Vacant area",
  propertyWidth: "Width",
  propertyLength: "Length",
  totalBuiltUpAreaSqFt: "Built-up area",
  yearOfConstruction: "Construction year",
  roomCount: "Rooms",
  floorCount: "Floors",
  basementArea: "Basement area",
  groundFloorArea: "Ground floor area",
  firstFloorArea: "First floor area",
  secondFloorArea: "Second floor area",
  thirdFloorArea: "Third floor area",
  shopAreaSqFt: "Shop area",
  shopNumber: "Shop count",
  shopName: "Shop name",
  tenantName: "Tenant",
  waterSupply: "Water supply",
  roadWidthMeters: "Road width (tax zone)",
  roadType: "Road type",
  taxpayerInfo: "Taxpayer",
  familyMemberCount: "Family members",
  wardNumber: "Ward",
  locality: "Locality",
}

const CHANGED_NAMES: Record<string, string> = {
  surveyId: "Property ID",
  ownerName: "Owner",
  ownerFatherName: "Father/husband",
  floorsRaw: "Floors",
  houseNo: "Old house number",
  presentHouseNo: "House number",
  waterSourceType: "Water source",
  taxRateZone: "Tax road zone",
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: "good" | "bad" | "quiet" }) {
  return (
    <div
      className={cn(
        "rounded-lg border p-3",
        tone === "good" && value > 0 && "border-success/40 bg-success-soft",
        tone === "bad" && value > 0 && "border-destructive/40 bg-destructive/5"
      )}
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold tabular-nums">{n(value)}</dd>
    </div>
  )
}

function CountTiles({ counts, done }: { counts: ImportCounts; done: boolean }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      <Tile label="Records in the file" value={counts.found} />
      <Tile label={done ? "Added" : "Will be added"} value={counts.inserted} tone="good" />
      <Tile label={done ? "Updated" : "Will be updated"} value={counts.updated} tone="good" />
      <Tile label="Already the same" value={counts.unchanged + counts.skipped} />
      <Tile label="Repeated in the file" value={counts.duplicatesInFile} tone="bad" />
      <Tile label="Rejected" value={counts.rejected} tone="bad" />
    </dl>
  )
}

function WardTable({ wards, done }: { wards: ImportWard[]; done: boolean }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[480px] text-sm">
        <caption className="sr-only">Properties in each ward before and after this import</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="p-2 text-left font-medium">Ward</th>
            <th scope="col" className="p-2 text-right font-medium">Records in the file</th>
            <th scope="col" className="p-2 text-right font-medium">In the portal before</th>
            <th scope="col" className="p-2 text-right font-medium">{done ? "In the portal now" : "After the import"}</th>
          </tr>
        </thead>
        <tbody>
          {wards.map((ward) => (
            <tr key={ward.wardId} className="border-t">
              <th scope="row" className="p-2 text-left font-medium">Ward {ward.wardNumber}</th>
              <td className="p-2 text-right tabular-nums">{n(ward.rowsInFile)}</td>
              <td className="p-2 text-right tabular-nums">{n(ward.propertiesBefore)}</td>
              <td className="p-2 text-right font-semibold tabular-nums">{n(ward.propertiesAfter)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Facts about the data that somebody in the office should know or decide. */
function DataNotes({ counts }: { counts: ImportCounts }) {
  const notes: ReactNode[] = []
  if (counts.ownerFromRegisteredColumn > 0) {
    notes.push(
      <>
        <strong>{n(counts.ownerFromRegisteredColumn)}</strong> consumers take their name from “मकान मालिक का नाम”, because “नये मकान मालिक” is blank for them.
      </>
    )
  }
  if (counts.ownerMissing > 0) notes.push(<><strong>{n(counts.ownerMissing)}</strong> records have no owner name in either column.</>)
  if (counts.mobileMissing > 0) notes.push(<><strong>{n(counts.mobileMissing)}</strong> records have no mobile number.</>)
  if (counts.shopAreaOutsideFloors > 0) {
    notes.push(
      <>
        <strong>{n(counts.shopAreaOutsideFloors)}</strong> properties have a shop area. It is saved, but tax is worked out on the floors only, so the shop area is not taxed. The office must decide.
      </>
    )
  }
  if (counts.vacantPlotsAsCommercial > 0) {
    notes.push(
      <>
        <strong>{n(counts.vacantPlotsAsCommercial)}</strong> plots have no building but are marked non-residential, so they are treated as commercial and get water and drainage tax. The office must decide.
      </>
    )
  }
  if (notes.length === 0) return null
  return (
    <Notice tone="warning">
      <p className="font-medium">About this data</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {notes.map((note, index) => (
          <li key={index}>{note}</li>
        ))}
      </ul>
    </Notice>
  )
}

export function ImportSummary({ mapping }: { mapping: NonNullable<ImportJob["columnMapping"]> }) {
  if (!mapping.summary) return null
  return (
    <div className="space-y-4">
      <CountTiles counts={mapping.summary} done />
      <WardTable wards={mapping.wards ?? []} done />
      <DataNotes counts={mapping.summary} />
    </div>
  )
}

export function DryRunReport({
  jobId,
  importing,
  onImport,
}: {
  jobId: string
  importing: boolean
  onImport: () => void
}) {
  const dryRun = useQuery({
    queryKey: ["import-dry-run", jobId],
    retry: false,
    gcTime: 0,
    queryFn: async () => (await api.get<DryRun>(`/api/v1/imports/${jobId}/dry-run`)).data,
  })
  // Other workbook layouts have no dry run; they import as they always did.
  const unsupported = dryRun.error instanceof ApiError && dryRun.error.code === "DRY_RUN_UNSUPPORTED"

  if (dryRun.isLoading) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">Checking every row. Nothing is being saved…</p>
        <LoadingBlock rows={5} />
      </div>
    )
  }
  if (dryRun.isError && !unsupported) {
    return <ErrorBlock error={dryRun.error} onRetry={() => void dryRun.refetch()} />
  }
  const report = dryRun.data
  const willChange = report ? report.counts.inserted + report.counts.updated + report.notInFile.willBeRemoved : 1

  return (
    <div className="space-y-4">
      {report ? (
        <>
          <Notice>
            <p>
              <strong>Dry run.</strong> This is what the import will do. Nothing has been saved. If any step fails during the import, all of it is undone.
            </p>
          </Notice>
          <CountTiles counts={report.counts} done={false} />
          <WardTable wards={report.wards} done={false} />
          <DataNotes counts={report.counts} />
          {report.changedFields.length > 0 ? (
            <p className="text-sm">
              <span className="font-medium">Fields that change:</span>{" "}
              {report.changedFields.map((row) => `${CHANGED_NAMES[row.field] ?? FIELD_NAMES[row.field] ?? row.field} (${n(row.count)})`).join(", ")}
            </p>
          ) : null}
          {report.notInFile.total > 0 ? (
            <p className="text-sm">
              <strong>{n(report.notInFile.total)}</strong> properties in the portal are not in this file.{" "}
              {report.notInFile.willBeRemoved > 0
                ? `${n(report.notInFile.willBeRemoved)} of them came from an earlier import, have no tax records, and will be removed.`
                : "None of them will be removed."}
            </p>
          ) : null}
          {report.issues.length > 0 ? <IssueTable report={report} /> : null}
          <details className="rounded-lg border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
              Column matching: {report.columns.filter((column) => column.field).length} of {report.columns.length} columns used
            </summary>
            <ul className="grid gap-x-6 gap-y-1 border-t p-3 text-sm sm:grid-cols-2">
              {report.columns.map((column, index) => (
                <li key={index} className="flex justify-between gap-3">
                  <span>{column.header}</span>
                  <span className={column.field ? "text-muted-foreground" : "font-medium text-destructive"}>
                    {column.field ? (FIELD_NAMES[column.field] ?? column.field) : "Not used"}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
      <Button size="lg" className="cursor-pointer" disabled={importing || willChange === 0} onClick={onImport}>
        {importing ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        {report
          ? willChange === 0
            ? "Nothing to import. The portal already has this data"
            : `Import ${n(report.counts.inserted + report.counts.updated)} records`
          : "Import"}
      </Button>
    </div>
  )
}

function IssueTable({ report }: { report: DryRun }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">
        Rows to check in Excel ({n(report.issuesTotal)}
        {report.issuesTotal > report.issues.length ? `, first ${report.issues.length} shown` : ""})
      </p>
      <div className="relative max-h-96 overflow-auto rounded-lg border">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Rejected rows and warnings</caption>
          <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="p-2 text-left font-medium">Excel row</th>
              <th scope="col" className="p-2 text-left font-medium">Result</th>
              <th scope="col" className="p-2 text-left font-medium">Reason</th>
            </tr>
          </thead>
          <tbody>
            {report.issues.map((issue, index) => (
              <tr key={index} className="border-t">
                <td className="p-2 tabular-nums">{issue.rowNumber}</td>
                <td className="p-2">
                  <Badge variant={issue.severity === "error" ? "destructive" : "secondary"}>
                    {issue.severity === "error" ? "Rejected" : "Check"}
                  </Badge>
                </td>
                <td className="p-2">{issue.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
