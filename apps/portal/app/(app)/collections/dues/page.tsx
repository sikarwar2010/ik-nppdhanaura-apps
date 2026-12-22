"use client"

import { useQuery } from "@tanstack/react-query"
import Link from "next/link"
import * as React from "react"
import { toast } from "sonner"

import { Button, buttonVariants } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"

import { EmptyBlock, ErrorBlock, LoadingBlock, selectClass } from "@/components/admin/admin-ui"
import { usePermission } from "@/hooks/use-permission"
import { api } from "@/lib/api"
import { downloadAuthenticatedExport } from "@/lib/download-blob"
import { formatApiError } from "@/lib/format-api-error"
import { inr, StatusBadge, useCollectionLookups, useSelectedAssessmentYear } from "../collection-shared"

type Row = {
  surveyId: string
  propertyId: string
  ownerName: string | null
  wardName: string
  currentYearDemand: string
  previousArrears: string
  rebate: string
  penalty: string
  payable: string
  collected: string
  outstanding: string
  status: string
}

export default function OutstandingPage() {
  const { years, wards } = useCollectionLookups()
  const { hasPermission } = usePermission()
  const [assessmentYearId, setAssessmentYearId] = useSelectedAssessmentYear(years)
  const [wardId, setWardId] = React.useState("")
  const [term, setTerm] = React.useState("")
  const [search, setSearch] = React.useState("")
  const [exporting, setExporting] = React.useState(false)
  const [page, setPage] = React.useState(1)
  const [sortBy, setSortBy] = React.useState("outstanding")
  const [sortOrder, setSortOrder] = React.useState("desc")

  React.useEffect(() => {
    const t = setTimeout(() => {
      setSearch(term.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [term])

  const params = new URLSearchParams({
    assessmentYearId,
    page: String(page),
    pageSize: "20",
    sortBy,
    sortOrder,
  })
  if (wardId) params.set("wardId", wardId)
  if (search) params.set("search", search)

  const list = useQuery({
    queryKey: ["collection-dues", params.toString()],
    enabled: Boolean(assessmentYearId),
    queryFn: () =>
      api
        .get<{ items: Row[]; meta: { page: number; totalPages: number; total: number } }>(
          `/api/v1/collections/properties?${params}`
        )
        .then((res) => res.data),
    placeholderData: (previous) => previous,
  })
  const canCollect = hasPermission("payment:collect")

  async function exportExcel() {
    setExporting(true)
    try {
      await downloadAuthenticatedExport(`/api/v1/collections/dues/export?${params}`, "outstanding-dues.xlsx")
    } catch (error) {
      toast.error(formatApiError(error, "The Excel file was not created"))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span>Assessment year</span>
          <select className={selectClass} value={assessmentYearId} onChange={(event) => { setAssessmentYearId(event.target.value); setPage(1) }}>
            {years.map((year) => (
              <option key={year.id} value={year.id}>{year.name}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>Ward</span>
          <select className={selectClass} value={wardId} onChange={(event) => { setWardId(event.target.value); setPage(1) }}>
            <option value="">All wards</option>
            {wards.map((ward) => (
              <option key={ward.id} value={ward.id}>{ward.number} — {ward.name}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>Search</span>
          <Input value={term} placeholder="House no., name, mobile" onChange={(event) => setTerm(event.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span>Sort</span>
          <select className={selectClass} value={`${sortBy}:${sortOrder}`} onChange={(event) => {
            const [field, order] = event.target.value.split(":")
            setSortBy(field ?? "outstanding")
            setSortOrder(order ?? "desc")
            setPage(1)
          }}>
            <option value="outstanding:desc">Outstanding high to low</option>
            <option value="outstanding:asc">Outstanding low to high</option>
            <option value="surveyId:asc">Property ID</option>
            <option value="ownerName:asc">Owner</option>
          </select>
        </label>
        {hasPermission("report:export") ? (
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer"
            disabled={exporting}
            onClick={() => void exportExcel()}
          >
            {exporting ? "Preparing the file…" : "Export Excel"}
          </Button>
        ) : null}
      </div>
      {list.isLoading ? <LoadingBlock rows={8} /> : null}
      {list.isError ? <ErrorBlock error={list.error} onRetry={() => void list.refetch()} /> : null}
      {list.data?.items.length === 0 ? (
        <EmptyBlock title="No dues match / कोई बकाया नहीं मिला">Change the ward, year or search above.</EmptyBlock>
      ) : null}
      <div className="relative overflow-x-auto rounded-lg border" hidden={!list.data?.items.length}>
        <table className="w-full text-sm">
          <caption className="sr-only">Outstanding dues of each property</caption>
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="p-2 text-left font-medium">Property</th>
              <th scope="col" className="p-2 text-left font-medium">Owner</th>
              <th scope="col" className="p-2 text-left font-medium">Ward</th>
              <th scope="col" className="p-2 text-right font-medium">Current demand</th>
              <th scope="col" className="p-2 text-right font-medium">Arrears</th>
              <th scope="col" className="p-2 text-right font-medium">Rebate</th>
              <th scope="col" className="p-2 text-right font-medium">Penalty</th>
              <th scope="col" className="p-2 text-right font-medium">Payable</th>
              <th scope="col" className="p-2 text-right font-medium">Collected</th>
              <th scope="col" className="p-2 text-right font-medium">Outstanding</th>
              <th scope="col" className="p-2 text-left font-medium">Status</th>
              <th scope="col" className="p-2 text-left font-medium">Open</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((row) => (
              <tr key={row.surveyId} className="border-t">
                <td className="p-2 font-mono text-xs">{row.propertyId}</td>
                <td className="p-2">{row.ownerName ?? "—"}</td>
                <td className="p-2">{row.wardName}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.currentYearDemand)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.previousArrears)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.rebate)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.penalty)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.payable)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.collected)}</td>
                <td className="p-2 text-right tabular-nums">{inr(row.outstanding)}</td>
                <td className="p-2"><StatusBadge status={row.status} /></td>
                <td className="p-2">
                  <span className="flex gap-1">
                    {canCollect ? (
                      <Link
                        className={buttonVariants({ size: "sm" })}
                        href={`/collections?surveyId=${row.surveyId}`}
                        aria-label={`Collect from ${row.ownerName ?? row.propertyId}`}
                      >
                        Collect
                      </Link>
                    ) : null}
                    <Link
                      className={buttonVariants({ size: "sm", variant: "outline" })}
                      href={`/collections/ledger?surveyId=${row.surveyId}`}
                      aria-label={`Ledger of ${row.ownerName ?? row.propertyId}`}
                    >
                      Ledger
                    </Link>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <Button type="button" variant="outline" className="cursor-pointer" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Previous</Button>
        <span>
          Page {list.data?.meta.page ?? page} of {list.data?.meta.totalPages ?? 1} · {list.data?.meta.total ?? 0} properties
        </span>
        <Button type="button" variant="outline" className="cursor-pointer" disabled={!list.data || page >= list.data.meta.totalPages} onClick={() => setPage((current) => current + 1)}>Next</Button>
      </div>
    </div>
  )
}
