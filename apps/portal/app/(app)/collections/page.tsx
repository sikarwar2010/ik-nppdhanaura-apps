"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, BookOpen, CheckCircle2, ChevronRight, Loader2, Plus, Printer, Search } from "lucide-react"
import Link from "next/link"
import * as React from "react"
import { toast } from "sonner"

import { Button, buttonVariants } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Textarea } from "@workspace/ui/components/textarea"
import { cn } from "@workspace/ui/lib/utils"

import {
  ConfirmDialog,
  EmptyBlock,
  ErrorBlock,
  Field,
  LoadingBlock,
  Notice,
  Panel,
  selectClass,
} from "@/components/admin/admin-ui"
import { usePermission } from "@/hooks/use-permission"
import { api, ApiError } from "@/lib/api"
import { collectionAdvance, demandPublishOffer, quoteDemandPublished } from "@/lib/collection-eligibility"
import { checkPayment, outcomeUnknown, paiseToString, taxKindOf, type TaxKind } from "@/lib/counter-payment"
import { formatApiError } from "@/lib/format-api-error"
import {
  activeBuckets,
  AllocationTable,
  BUCKET_LABELS,
  inr,
  printReceipt,
  ReceiptActions,
  StatusBadge,
  TAX_BUCKETS,
  TaxSummaryTable,
  toPaise,
  useCollectionLookups,
  useSelectedAssessmentYear,
  type AllocationLine,
  type TaxBucket,
  type TaxPosition,
  type TaxSummaryLine,
} from "./collection-shared"

type Summary = {
  currentYearDemand: string
  previousArrears: string
  totalPayable: string
  totalCollected: string
  totalOutstanding: string
  propertiesWithDues: number
  fullyPaid: number
  partialPayments: number
  todayOfflineAmount: string
  todayOfflineCount: number
}

type PropertyRow = {
  surveyId: string
  propertyId: string
  ownerName: string | null
  wardName: string
  payable: string
  collected: string
  outstanding: string
  status: string
}

type SearchHit = {
  surveyId: string
  propertyId: string
  ownerName: string | null
  fatherName: string | null
  wardName: string
  wardNumber: number
  houseNo: string | null
  oldHouseNo: string | null
  address: string
  mobile: string | null
}

type Quote = {
  property: SearchHit & {
    propertyType: string | null
    roadType: string | null
    plotAreaSqFt: string | null
    builtUpAreaSqFt: string | null
  }
  assessmentYear: { id: string; name: string }
  demandReference: string | null
  /** Set by the quote API from the published demand row. Absent on older responses. */
  demandPublished?: boolean
  penalty: string
  interest: string
  rebate: string
  approvedCredits: string
  approvedDebits: string
  netOutstanding: string
  paymentsAllocated: string
  authoritative: boolean
  warning: string | null
  taxPosition: TaxPosition
  years: Array<{
    assessmentYearId: string
    assessmentYearName: string
    outstanding: string
    verificationStatus: string
  }>
}

type Preview = {
  amount: string
  outstandingBefore: string
  outstandingAfter: string
  paymentStatus: "PARTIALLY_PAID" | "PAID"
  taxKind: TaxKind
  taxSummary: TaxSummaryLine[]
  lines: AllocationLine[]
  rule: string
}

type Posted = {
  paymentId: string
  status: string
  amount: string
  receiptNumber: string | null
  paymentMode: string
  remaining: string | null
  outstandingBefore: string | null
  allocations: AllocationLine[] | null
  taxSummary: TaxSummaryLine[] | null
  created: boolean
}

const MODES = [
  { value: "CASH", label: "Cash / नकद" },
  { value: "UPI_MANUAL", label: "UPI / यूपीआई" },
  { value: "CHEQUE", label: "Cheque / चेक" },
  { value: "DD", label: "Demand draft / ड्राफ्ट" },
  { value: "OTHER", label: "Bank transfer / बैंक" },
] as const

const STEPS = ["Find consumer / खोजें", "Dues & payment / भुगतान", "Receipt / रसीद"] as const

const WARD_KEY = "npp.counter.ward"

const emptyParts = (): Record<TaxBucket, string> => ({
  propertyTax: "",
  waterTax: "",
  drainageTax: "",
  charges: "",
  historical: "",
})

function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())
}

/** HH:mm now in IST, for comparing with a typed payment time. */
function istNowTime(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date())
}

const emptyForm = (counterCode = "") => ({
  paymentMode: "CASH" as string,
  paymentDate: istToday(),
  paymentTime: "",
  reference: "",
  remarks: "",
  counterCode,
})

function houseLabel(property: { houseNo: string | null; oldHouseNo: string | null }): string {
  if (!property.houseNo) return "—"
  return property.oldHouseNo ? `${property.houseNo} (old / पुराना ${property.oldHouseNo})` : property.houseNo
}

function Stepper({ current }: { current: number }) {
  return (
    <ol aria-label="Collection progress" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {STEPS.map((label, index) => (
        <li
          key={label}
          aria-current={index === current ? "step" : undefined}
          className={cn("flex items-center gap-2", index === current ? "font-semibold" : "text-muted-foreground")}
        >
          {index > 0 ? <ChevronRight aria-hidden className="size-4 text-muted-foreground" /> : null}
          <span
            aria-hidden
            className={cn(
              "flex size-6 items-center justify-center rounded-full border text-xs tabular-nums",
              index === current && "border-primary bg-primary text-primary-foreground",
              index < current && "border-success text-success"
            )}
          >
            {index < current ? <CheckCircle2 className="size-4" /> : index + 1}
          </span>
          {label}
          <span className="sr-only">{index < current ? " (done)" : index === current ? " (current)" : ""}</span>
        </li>
      ))}
    </ol>
  )
}

function Figure({ label, value, emphasis }: { label: string; value: string; emphasis?: "due" | "paid" | "total" }) {
  return (
    <div
      className={cn(
        "rounded-lg border p-3",
        emphasis === "due" && "border-warning/50 bg-warning-soft",
        emphasis === "paid" && "border-success/40 bg-success-soft",
        emphasis === "total" && "bg-muted/50"
      )}
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  )
}

export default function OfflineCollectionPage() {
  const { years, wards } = useCollectionLookups()
  const { hasPermission, user } = usePermission()
  const canCollect = hasPermission("payment:collect")
  const queryClient = useQueryClient()
  const [assessmentYearId, setAssessmentYearId] = useSelectedAssessmentYear(years)

  const [step, setStep] = React.useState(0)
  const [surveyId, setSurveyId] = React.useState<string | null>(null)
  const [form, setForm] = React.useState(emptyForm)
  const [parts, setParts] = React.useState(emptyParts)
  const [reviewing, setReviewing] = React.useState(false)
  const [touched, setTouched] = React.useState(false)
  const [refusals, setRefusals] = React.useState(0)
  const [unconfirmed, setUnconfirmed] = React.useState(false)
  const [posted, setPosted] = React.useState<Posted | null>(null)
  /**
   * One key for each visit to a property. If an attempt is cut off and tried
   * again, even after editing the form, the server recognises it and returns
   * the first receipt instead of taking the money twice.
   */
  const idempotencyKey = React.useRef("")
  const headingRef = React.useRef<HTMLHeadingElement>(null)
  const printRef = React.useRef<HTMLButtonElement>(null)

  // Keyboard and screen-reader users follow each change of screen. On the
  // receipt screen the focus goes to Print, so Enter prints it.
  const shownStep = React.useRef(0)
  React.useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    if (step === 2 && printRef.current) printRef.current.focus()
    else if (step !== 0) headingRef.current?.focus()
  }, [step])

  // Go to the first wrong field in the same update that marks it. Moving the
  // focus a moment later could send quickly typed digits into another tax's box.
  React.useLayoutEffect(() => {
    if (refusals > 0) document.querySelector<HTMLElement>("#payment-form [aria-invalid=true]")?.focus()
  }, [refusals])

  const quote = useQuery({
    queryKey: ["collection-quote", surveyId, assessmentYearId],
    enabled: Boolean(surveyId && assessmentYearId),
    queryFn: () =>
      api
        .get<Quote>(`/api/v1/collections/quote?surveyId=${surveyId}&assessmentYearId=${assessmentYearId}`)
        .then((res) => res.data),
  })
  const advance = quote.data
    ? collectionAdvance({
        demandPublished: quoteDemandPublished(quote.data),
        authoritative: quote.data.authoritative,
        netOutstandingPaise: toPaise(quote.data.netOutstanding),
        assessmentYearName: quote.data.assessmentYear.name,
        warning: quote.data.warning,
      })
    : null

  const outstanding = quote.data?.taxPosition.outstanding
  const check = checkPayment({
    typed: parts,
    outstanding: outstanding ?? emptyParts(),
    paymentMode: form.paymentMode,
    reference: form.reference,
    paymentDate: form.paymentDate,
    paymentTime: form.paymentTime,
    today: istToday(),
    now: istNowTime(),
  })
  const request = {
    surveyId,
    assessmentYearId,
    amount: check.amount,
    taxKind: taxKindOf(check.parts),
    parts: check.parts,
  }

  const preview = useQuery({
    queryKey: ["collection-preview", request],
    enabled: reviewing && Boolean(surveyId) && check.valid,
    // The balance may have moved since the last look, so always ask again.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () => api.post<Preview>("/api/v1/collections/preview", request).then((res) => res.data),
  })

  const collect = useMutation({
    mutationFn: () =>
      api.post<Posted>("/api/v1/collections", {
        ...request,
        paymentMode: form.paymentMode,
        paymentDate: form.paymentDate || undefined,
        paymentTime: form.paymentTime || undefined,
        reference: form.reference.trim() || undefined,
        remarks: form.remarks.trim() || undefined,
        counterCode: form.counterCode.trim() || undefined,
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: (res) => {
      setPosted(res.data)
      setReviewing(false)
      setUnconfirmed(false)
      setStep(2)
      for (const key of ["collection-summary", "collection-properties", "collection-quote", "collection-receipts", "collection-ledger"]) {
        void queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
    onError: (error) => {
      const unknown = outcomeUnknown(error instanceof ApiError ? error : null)
      setUnconfirmed(unknown)
      if (unknown) return
      setReviewing(false)
      toast.error(formatApiError(error, "The payment was not recorded"))
      void quote.refetch()
    },
  })

  const publishDemand = useMutation({
    mutationFn: () => api.post("/api/v1/demands/publish", { surveyId, assessmentYearId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["collection-quote", surveyId, assessmentYearId] })
      toast.success("Demand published. Enter the payment.")
    },
    onError: (error) => toast.error(formatApiError(error, "The demand was not published")),
  })

  function startNew() {
    setStep(0)
    setSurveyId(null)
    setPosted(null)
    setTouched(false)
    setUnconfirmed(false)
    setParts(emptyParts())
    setForm(emptyForm(form.counterCode))
  }

  function pickProperty(id: string) {
    idempotencyKey.current = crypto.randomUUID()
    setSurveyId(id)
    setPosted(null)
    setTouched(false)
    setUnconfirmed(false)
    setParts(emptyParts())
    setForm(emptyForm(form.counterCode))
    setStep(1)
  }

  // "Collect" links on other pages open the property directly.
  const openedFromLink = React.useRef(false)
  React.useEffect(() => {
    if (openedFromLink.current || !canCollect) return
    openedFromLink.current = true
    const linked = new URLSearchParams(window.location.search).get("surveyId")
    if (linked) pickProperty(linked)
    // pickProperty only sets state, and the link is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canCollect])

  function review() {
    setTouched(true)
    if (!check.valid || !advance?.ok) {
      setRefusals((count) => count + 1)
      return
    }
    setReviewing(true)
  }

  const owed = (key: TaxBucket) => {
    const value = outstanding?.[key] ?? "0.00"
    return value.startsWith("-") ? 0n : (toPaise(value) ?? 0n)
  }
  const payable = TAX_BUCKETS.filter((key) => owed(key) > 0n)

  const yearSelect = (
    <Field id="collect-year" label="Assessment year / निर्धारण वर्ष">
      {(props) => (
        <select
          {...props}
          className={cn(selectClass, "sm:w-48")}
          value={assessmentYearId}
          disabled={step === 2 || unconfirmed}
          onChange={(event) => {
            setAssessmentYearId(event.target.value)
            setParts(emptyParts())
            setTouched(false)
          }}
        >
          {[...years]
            .sort((a, b) => b.code.localeCompare(a.code))
            .map((year) => (
              <option key={year.id} value={year.id}>
                {year.name}
              </option>
            ))}
        </select>
      )}
    </Field>
  )

  return (
    <div className="space-y-6">
      {canCollect ? (
        <Panel
          title={
            <span ref={headingRef} tabIndex={-1} className="outline-none">
              {STEPS[step]}
            </span>
          }
          actions={yearSelect}
        >
          <div className="space-y-5">
            <Stepper current={step} />
            {step === 0 ? <FindConsumer wards={wards} onPick={pickProperty} /> : null}

            {step === 1 && quote.isLoading ? <LoadingBlock rows={5} /> : null}
            {step === 1 && quote.isError ? (
              <>
                <ErrorBlock error={quote.error} onRetry={() => void quote.refetch()} />
                <Button type="button" variant="outline" className="cursor-pointer" onClick={startNew}>
                  <ArrowLeft aria-hidden className="size-4" /> Find another consumer
                </Button>
              </>
            ) : null}

            {step === 1 && quote.data && advance ? (
              <>
                <ConsumerDetails quote={quote.data} />
                {advance.ok ? null : (
                  <Notice tone={advance.code === "NOTHING_OUTSTANDING" ? "success" : "warning"}>
                    <p>{advance.message}</p>
                    {advance.code === "DEMAND_NOT_PUBLISHED" ? (
                      <p className="mt-1 text-muted-foreground">
                        The amounts below are an estimate from the rate table. They can be collected only after the demand is published.
                      </p>
                    ) : null}
                  </Notice>
                )}
                <form
                  id="payment-form"
                  className="space-y-4"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault()
                    review()
                  }}
                >
                  <DuesTable
                    position={quote.data.taxPosition}
                    parts={parts}
                    errors={touched ? check.partErrors : {}}
                    editable={advance.ok && !unconfirmed}
                    total={check.amount}
                    onChange={(key, value) => setParts((current) => ({ ...current, [key]: value }))}
                    onPayAll={() =>
                      setParts({
                        ...emptyParts(),
                        ...Object.fromEntries(payable.map((key) => [key, paiseToString(owed(key))])),
                      })
                    }
                  />
                  {touched && check.errors.amount ? (
                    <p role="alert" className="text-sm font-medium text-destructive">{check.errors.amount}</p>
                  ) : null}
                  <YearsAndCharges quote={quote.data} />

                  {advance.ok ? (
                    <PaymentMethod
                      form={form}
                      errors={touched ? check.errors : {}}
                      collector={user?.name ?? "—"}
                      onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
                    />
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                    <Button type="button" variant="outline" size="lg" className="cursor-pointer" disabled={unconfirmed} onClick={startNew}>
                      <ArrowLeft aria-hidden className="size-4" /> Find another consumer
                    </Button>
                    {advance.ok ? (
                      <Button type="submit" size="lg" className="min-w-56 cursor-pointer text-base">
                        Review payment{check.amount === "0.00" ? "" : ` of ${inr(check.amount)}`}
                      </Button>
                    ) : (
                      <BlockedActions
                        code={advance.code}
                        offer={demandPublishOffer({
                          canPublish: hasPermission("demand:publish"),
                          canOpenLedger: hasPermission("report:read"),
                        })}
                        publishing={publishDemand.isPending}
                        onPublish={() => {
                          if (!publishDemand.isPending) publishDemand.mutate()
                        }}
                        onRetry={() => void quote.refetch()}
                      />
                    )}
                  </div>
                </form>
              </>
            ) : null}

            {step === 2 && posted ? (
              <PostedPayment posted={posted} surveyId={surveyId} printRef={printRef} onNew={startNew} />
            ) : null}
          </div>
        </Panel>
      ) : (
        <Notice>You can view collections and ledgers. Posting payments needs the “Collect offline tax” permission.</Notice>
      )}

      {quote.data ? (
        <ConfirmDialog
          open={reviewing}
          onOpenChange={setReviewing}
          hideReason
          title="Check and record this payment / भुगतान जाँचें"
          cancelLabel="Change / बदलें"
          confirmLabel={
            unconfirmed ? "Try again safely" : `Record payment of ${inr(check.amount)}`
          }
          pending={collect.isPending}
          confirmDisabled={!preview.data}
          onConfirm={() => collect.mutate()}
          description={
            <div className="space-y-3 text-foreground" aria-live="polite">
              {unconfirmed ? (
                <Notice tone="warning">
                  <p className="font-medium">The server did not confirm whether this payment was saved.</p>
                  <p>Press “Try again safely”. If it was already saved you will get the same receipt. It cannot be taken twice.</p>
                </Notice>
              ) : null}
              {preview.isLoading ? <LoadingBlock rows={4} /> : null}
              {preview.isError && !unconfirmed ? (
                <ErrorBlock error={preview.error} onRetry={() => void preview.refetch()} />
              ) : null}
              {preview.data ? (
                <>
                  <p className="text-base font-semibold">
                    {quote.data.property.ownerName ?? "—"}
                    <span className="block text-sm font-normal text-muted-foreground">
                      House {houseLabel(quote.data.property)} · Ward {quote.data.property.wardNumber} ·{" "}
                      <span className="font-mono text-xs">{quote.data.property.propertyId}</span>
                    </span>
                  </p>
                  <dl className="grid grid-cols-3 gap-2">
                    <Figure label="Due / देय" value={inr(preview.data.outstandingBefore)} emphasis="total" />
                    <Figure label="Received / प्राप्त" value={inr(preview.data.amount)} emphasis="paid" />
                    <Figure
                      label="Balance / शेष"
                      value={inr(preview.data.outstandingAfter)}
                      emphasis={preview.data.paymentStatus === "PAID" ? "total" : "due"}
                    />
                  </dl>
                  <ul className="divide-y rounded-lg border text-sm">
                    {preview.data.taxSummary.map((line) => (
                      <li key={line.bucket} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                        <span className="font-medium">{line.label} / {line.labelHi}</span>
                        <span className="tabular-nums">
                          {inr(line.paid)} paid · <strong>{inr(line.after)} left</strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm">
                    {MODES.find((mode) => mode.value === form.paymentMode)?.label}
                    {form.reference ? ` · Ref ${form.reference}` : ""} · {form.paymentDate}
                    {form.paymentTime ? ` ${form.paymentTime}` : ""} · for{" "}
                    {preview.data.lines.map((line) => line.assessmentYearName).join(", ")}
                  </p>
                </>
              ) : null}
            </div>
          }
        />
      ) : null}

      {step === 0 || !canCollect ? (
        <WardOverview
          assessmentYearId={assessmentYearId}
          wards={wards}
          canCollect={canCollect}
          onCollect={(id) => {
            pickProperty(id)
            window.scrollTo({ top: 0, behavior: "smooth" })
          }}
        />
      ) : null}
    </div>
  )
}

function FindConsumer({
  wards,
  onPick,
}: {
  wards: Array<{ id: string; name: string; number: number }>
  onPick: (surveyId: string) => void
}) {
  const [term, setTerm] = React.useState("")
  const [wardId, setWardId] = React.useState("")
  const [debounced, setDebounced] = React.useState("")
  const firstHit = React.useRef<HTMLButtonElement>(null)

  // A clerk usually works one ward at a time, so this browser remembers it.
  React.useEffect(() => {
    try {
      setWardId(window.localStorage.getItem(WARD_KEY) ?? "")
    } catch {
      // Storage can be switched off; the choice is then not remembered.
    }
  }, [])
  function chooseWard(id: string) {
    setWardId(id)
    try {
      window.localStorage.setItem(WARD_KEY, id)
    } catch {
      // As above.
    }
  }

  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 250)
    return () => clearTimeout(t)
  }, [term])

  const ready = debounced.length >= (wardId || /^\d+$/.test(debounced) ? 1 : 2)
  const hits = useQuery({
    queryKey: ["collection-search", debounced, wardId],
    enabled: ready,
    queryFn: () =>
      api
        .get<SearchHit[]>(
          `/api/v1/collections/properties/search?q=${encodeURIComponent(debounced)}${wardId ? `&wardId=${wardId}` : ""}`
        )
        .then((res) => res.data),
  })
  const ward = wards.find((item) => item.id === wardId)

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_16rem]">
        <Field
          id="collect-search"
          label="Search property / संपत्ति खोजें"
          hint="House number (new or old), owner or father's name, mobile number, or property ID. Press Enter to open the result."
        >
          {(props) => (
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
              <Input
                {...props}
                autoFocus
                className="h-12 pl-10 text-base"
                value={term}
                autoComplete="off"
                enterKeyHint="search"
                onChange={(event) => setTerm(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== "ArrowDown") return
                  // Only results for what is typed now, never for an earlier search.
                  if (!hits.data?.length || debounced !== term.trim()) return
                  event.preventDefault()
                  if (event.key === "Enter" && hits.data.length === 1) onPick(hits.data[0]!.surveyId)
                  else firstHit.current?.focus()
                }}
                placeholder="e.g. 24, रमेश, 98765 43210"
              />
            </div>
          )}
        </Field>
        <Field id="collect-ward" label="Ward / वार्ड">
          {(props) => (
            <select {...props} className={cn(selectClass, "h-12 text-base")} value={wardId} onChange={(event) => chooseWard(event.target.value)}>
              <option value="">All wards / सभी वार्ड</option>
              {[...wards]
                .sort((a, b) => a.number - b.number)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.number} — {item.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
      </div>
      {hits.isFetching && !hits.data ? <LoadingBlock rows={2} /> : null}
      {hits.isError ? <ErrorBlock error={hits.error} onRetry={() => void hits.refetch()} /> : null}
      {ready && hits.data?.length === 0 ? (
        <EmptyBlock title={`Nothing found for “${debounced}”${ward ? ` in Ward ${ward.number}` : ""}`}>
          {ward ? (
            <Button type="button" variant="outline" size="sm" className="cursor-pointer" onClick={() => chooseWard("")}>
              Search all wards
            </Button>
          ) : (
            "Try the house number with its ward, the mobile number, or part of the name as it is written in the record."
          )}
        </EmptyBlock>
      ) : null}
      {ready && hits.data && hits.data.length > 0 ? (
        <ul className="divide-y rounded-lg border" aria-label="Matching properties">
          {hits.data.map((hit, index) => (
            <li key={hit.surveyId}>
              <button
                ref={index === 0 ? firstHit : undefined}
                type="button"
                className="grid w-full cursor-pointer gap-x-4 gap-y-0.5 px-3 py-3 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-center"
                onClick={() => onPick(hit.surveyId)}
                onKeyDown={(event) => {
                  const row = event.currentTarget.closest("li")
                  const next = event.key === "ArrowDown" ? row?.nextElementSibling : event.key === "ArrowUp" ? row?.previousElementSibling : null
                  if (!next) return
                  event.preventDefault()
                  next.querySelector("button")?.focus()
                }}
              >
                <span>
                  <span className="text-base font-semibold">House {hit.houseNo ?? "—"}</span>
                  {hit.oldHouseNo ? <span className="block text-xs text-muted-foreground">old / पुराना {hit.oldHouseNo}</span> : null}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-base font-medium">{hit.ownerName ?? "Name not recorded"}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[hit.fatherName ? `Father/husband: ${hit.fatherName}` : null, hit.mobile].filter(Boolean).join(" · ") || "—"}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground sm:text-right">
                  Ward {hit.wardNumber}
                  <span className="block font-mono">{hit.propertyId}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hits.data?.length === 25 ? (
        <p className="text-sm text-muted-foreground">Showing the 25 closest matches. Choose a ward or type more to narrow them.</p>
      ) : null}
    </div>
  )
}

function ConsumerDetails({ quote }: { quote: Quote }) {
  const { property } = quote
  const area = [
    property.plotAreaSqFt ? `Plot ${Number(property.plotAreaSqFt)} sq ft` : null,
    property.builtUpAreaSqFt ? `Built ${Number(property.builtUpAreaSqFt)} sq ft` : null,
  ].filter(Boolean)
  const rows: Array<[string, React.ReactNode]> = [
    ["Father / husband · पिता/पति", property.fatherName ?? "—"],
    ["House no. · मकान नं.", houseLabel(property)],
    ["Ward · वार्ड", `${property.wardNumber} — ${property.wardName}`],
    ["Mobile · मोबाइल", property.mobile ?? "—"],
    ["Property · संपत्ति", [property.propertyType, ...area].filter(Boolean).join(" · ") || "—"],
    ["Property ID", <span key="id" className="font-mono text-sm">{property.propertyId}</span>],
    ["Demand · मांग", quote.demandReference ? <span key="d" className="font-mono text-sm">{quote.demandReference}</span> : "Not published"],
  ]
  return (
    <section aria-label="Consumer" className="rounded-lg border bg-muted/30 p-4">
      <p className="text-lg font-semibold">{property.ownerName ?? "Name not recorded"}</p>
      <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** The dues, with the amount being paid typed beside each tax. */
function DuesTable({
  position,
  parts,
  errors,
  editable,
  total,
  onChange,
  onPayAll,
}: {
  position: TaxPosition
  parts: Record<TaxBucket, string>
  errors: Partial<Record<TaxBucket, string>>
  editable: boolean
  total: string
  onChange: (key: TaxBucket, value: string) => void
  onPayAll: () => void
}) {
  return (
    <div className="relative overflow-x-auto rounded-lg border">
      <table className="w-full text-sm md:min-w-[720px]">
        <caption className="sr-only">Dues for each tax and the amount being paid now</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="p-3 text-left font-medium">Tax / कर</th>
            <th scope="col" className="hidden md:table-cell p-3 text-right font-medium">Old arrears / पूर्व बकाया</th>
            <th scope="col" className="hidden md:table-cell p-3 text-right font-medium">This year / चालू वर्ष</th>
            <th scope="col" className="hidden md:table-cell p-3 text-right font-medium">Paid / जमा</th>
            <th scope="col" className="p-3 text-right font-medium">Due now / देय</th>
            {editable ? <th scope="col" className="p-3 text-left md:w-64 font-medium">Paying now / अभी भुगतान (₹)</th> : null}
          </tr>
        </thead>
        <tbody>
          {activeBuckets(position).map((key) => {
            const due = position.outstanding[key]
            const none = due.startsWith("-") || (toPaise(due) ?? 0n) <= 0n
            const errorId = errors[key] ? `pay-${key}-error` : undefined
            return (
              <tr key={key} className="border-t align-middle">
                <th scope="row" className="p-3 text-left text-base font-medium">
                  {BUCKET_LABELS[key]}
                  {/* The columns hidden on a phone, kept as one line. */}
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground tabular-nums md:hidden">
                    Arrears {inr(position.arrears[key])}, this year {inr(position.current[key])}, paid {inr(position.paid[key])}
                  </span>
                </th>
                <td className="hidden md:table-cell p-3 text-right tabular-nums">{inr(position.arrears[key])}</td>
                <td className="hidden md:table-cell p-3 text-right tabular-nums">{inr(position.current[key])}</td>
                <td className="hidden md:table-cell p-3 text-right tabular-nums">{inr(position.paid[key])}</td>
                <td className="p-3 text-right text-base font-semibold tabular-nums">{inr(due)}</td>
                {editable ? (
                  <td className="p-3">
                    {none ? (
                      <span className="text-muted-foreground">Nothing due / कुछ देय नहीं</span>
                    ) : (
                      <>
                        <span className="flex flex-col gap-2 md:flex-row">
                          <Input
                            aria-label={`${BUCKET_LABELS[key]}: amount paying now`}
                            aria-invalid={errorId ? true : undefined}
                            aria-describedby={errorId}
                            inputMode="decimal"
                            autoComplete="off"
                            className="h-11 min-w-24 text-right text-base tabular-nums"
                            placeholder="0.00"
                            value={parts[key]}
                            onChange={(event) => onChange(key, event.target.value)}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            className="h-11 shrink-0 cursor-pointer"
                            aria-label={`Pay the full ${BUCKET_LABELS[key]}`}
                            onClick={() => onChange(key, due)}
                          >
                            Full / पूरा
                          </Button>
                        </span>
                        {errorId ? <span id={errorId} className="mt-1 block text-xs font-medium text-destructive">{errors[key]}</span> : null}
                      </>
                    )}
                  </td>
                ) : null}
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t bg-muted/40">
            <th scope="row" className="p-3 text-left text-base font-semibold">Total / कुल</th>
            <td aria-hidden colSpan={3} className="hidden md:table-cell" />
            <td className="p-3 text-right text-base font-semibold tabular-nums">{inr(position.total)}</td>
            {editable ? (
              <td className="p-3">
                <span className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                  <output aria-live="polite" className="text-lg font-semibold tabular-nums">{inr(total)}</output>
                  <Button type="button" variant="secondary" className="h-auto min-h-10 cursor-pointer whitespace-normal" onClick={onPayAll}>
                    Pay all dues / पूरा बकाया
                  </Button>
                </span>
              </td>
            ) : null}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

function YearsAndCharges({ quote }: { quote: Quote }) {
  const unpaid = quote.years.filter(
    (year) => year.verificationStatus === "VERIFIED" && (toPaise(year.outstanding) ?? 0n) > 0n
  )
  const charges = sumMoneyStrings(quote.penalty, quote.interest, quote.approvedDebits)
  const reductions = sumMoneyStrings(quote.rebate, quote.approvedCredits)
  const byYear = quote.taxPosition.years.filter((year) => year.verified)
  return (
    <div className="space-y-2 text-sm">
      <p className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
        <span>Penalty &amp; interest this year: <strong className="text-foreground tabular-nums">{inr(charges)}</strong></span>
        <span>Rebate &amp; credits this year: <strong className="text-foreground tabular-nums">{inr(reductions)}</strong></span>
        {unpaid.length > 0 ? (
          <span>Unpaid years: <strong className="text-foreground">{unpaid.map((year) => `${year.assessmentYearName} (${inr(year.outstanding)})`).join(", ")}</strong></span>
        ) : null}
      </p>
      {byYear.length > 1 ? (
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-3 py-2 font-medium">Year-wise dues / वर्षवार बकाया</summary>
          <div className="relative overflow-x-auto border-t">
            <table className="w-full min-w-[560px] text-sm">
              <caption className="sr-only">Balance of each tax in each assessment year</caption>
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="p-2 text-left font-medium">Year / वर्ष</th>
                  {activeBuckets(quote.taxPosition).map((key) => (
                    <th key={key} scope="col" className="p-2 text-right font-medium">{BUCKET_LABELS[key]}</th>
                  ))}
                  <th scope="col" className="p-2 text-right font-medium">Balance / शेष</th>
                </tr>
              </thead>
              <tbody>
                {byYear.map((year) => (
                  <tr key={year.assessmentYearCode} className="border-t">
                    <th scope="row" className="p-2 text-left font-medium">{year.assessmentYearName}</th>
                    {activeBuckets(quote.taxPosition).map((key) => (
                      <td key={key} className="p-2 text-right tabular-nums">{inr(year.ledger.balance[key])}</td>
                    ))}
                    <td className="p-2 text-right font-semibold tabular-nums">{inr(year.ledger.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  )
}

type PaymentForm = ReturnType<typeof emptyForm>

function PaymentMethod({
  form,
  errors,
  collector,
  onChange,
}: {
  form: PaymentForm
  errors: { reference?: string; paymentDate?: string; paymentTime?: string }
  collector: string
  onChange: (patch: Partial<PaymentForm>) => void
}) {
  const needsReference = form.paymentMode !== "CASH"
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">Paid by / भुगतान का प्रकार</legend>
        <div className="flex flex-wrap gap-2">
          {MODES.map((mode) => (
            <label
              key={mode.value}
              className={cn(
                "flex h-11 cursor-pointer items-center gap-2 rounded-lg border px-4 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                form.paymentMode === mode.value && "border-primary bg-primary/10"
              )}
            >
              <input
                type="radio"
                name="payment-mode"
                className="size-4"
                value={mode.value}
                checked={form.paymentMode === mode.value}
                onChange={() => onChange({ paymentMode: mode.value, ...(mode.value === "CASH" ? { reference: "" } : {}) })}
              />
              {mode.label}
            </label>
          ))}
        </div>
      </fieldset>
      {needsReference ? (
        <div className="max-w-md">
          <Field id="collect-ref" label="Cheque / draft / UPI / transfer reference" required error={errors.reference}>
            {(props) => (
              <Input {...props} className="h-11" autoComplete="off" value={form.reference} onChange={(event) => onChange({ reference: event.target.value })} />
            )}
          </Field>
        </div>
      ) : null}
      {needsReference && form.paymentMode !== "UPI_MANUAL" ? (
        <Notice>
          This is recorded as <strong>pending</strong>. The balance and the receipt change only after it is confirmed as cleared on the Receipts tab.
        </Notice>
      ) : null}
      <details className="rounded-lg border" open={errors.paymentDate || errors.paymentTime ? true : undefined}>
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
          Date, counter and remarks / दिनांक, काउंटर, टिप्पणी
          <span className="ml-2 font-normal text-muted-foreground">
            {form.paymentDate === istToday() ? "Today" : form.paymentDate}
            {form.counterCode ? ` · Counter ${form.counterCode}` : ""} · {collector}
          </span>
        </summary>
        <div className="grid gap-4 border-t p-3 sm:grid-cols-3">
          <Field id="collect-date" label="Payment date / दिनांक" required error={errors.paymentDate}>
            {(props) => (
              <Input {...props} type="date" max={istToday()} value={form.paymentDate} onChange={(event) => onChange({ paymentDate: event.target.value })} />
            )}
          </Field>
          <Field id="collect-time" label="Payment time / समय" hint="Optional. Blank records the current time today, or 12:00 noon for an earlier date." error={errors.paymentTime}>
            {(props) => (
              <Input {...props} type="time" value={form.paymentTime} onChange={(event) => onChange({ paymentTime: event.target.value })} />
            )}
          </Field>
          <Field id="collect-counter" label="Counter / काउंटर" hint="Optional. Printed on the office copy.">
            {(props) => <Input {...props} value={form.counterCode} onChange={(event) => onChange({ counterCode: event.target.value })} />}
          </Field>
          <div className="sm:col-span-3">
            <Field id="collect-remarks" label="Remarks / टिप्पणी" hint="Optional. Kept with the payment record.">
              {(props) => <Textarea {...props} rows={2} value={form.remarks} onChange={(event) => onChange({ remarks: event.target.value })} />}
            </Field>
          </div>
        </div>
      </details>
    </div>
  )
}

function BlockedActions({
  code,
  offer,
  publishing,
  onPublish,
  onRetry,
}: {
  code: string
  offer: "publish" | "ledger" | "none"
  publishing: boolean
  onPublish: () => void
  onRetry: () => void
}) {
  if (code === "QUOTE_INVALID") {
    return (
      <Button type="button" variant="outline" size="lg" className="cursor-pointer" onClick={onRetry}>
        Load the dues again
      </Button>
    )
  }
  if (code !== "DEMAND_NOT_PUBLISHED") return null
  if (offer === "publish") {
    return (
      <Button type="button" size="lg" className="cursor-pointer" disabled={publishing} onClick={onPublish}>
        {publishing ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        Publish this property&apos;s demand
      </Button>
    )
  }
  if (offer === "ledger") {
    return (
      <Link href="/reports/tax-rates" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "cursor-pointer")}>
        Open Demand Ledger
      </Link>
    )
  }
  return <p className="text-sm text-muted-foreground">Ask a user who may publish demands to publish this property first.</p>
}

function PostedPayment({
  posted,
  surveyId,
  printRef,
  onNew,
}: {
  posted: Posted
  surveyId: string | null
  printRef: React.RefObject<HTMLButtonElement | null>
  onNew: () => void
}) {
  const settled = posted.status === "SUCCESS"
  return (
    <div className="space-y-4">
      <div aria-live="polite">
        {settled ? (
          <Notice tone="success">
            <p className="text-base font-semibold">
              Payment recorded / भुगतान दर्ज. Receipt <span className="font-mono">{posted.receiptNumber}</span>
            </p>
            {posted.created ? null : <p>This payment had already been saved, so this is the original receipt. Nothing was taken twice.</p>}
          </Notice>
        ) : (
          <Notice tone="warning">
            Recorded as <strong>pending</strong>. No receipt is issued and the balance does not change until it is confirmed on the Receipts tab.
          </Notice>
        )}
      </div>
      <dl className="grid gap-2 sm:grid-cols-3">
        {posted.outstandingBefore ? <Figure label="Due before / पहले देय" value={inr(posted.outstandingBefore)} emphasis="total" /> : null}
        <Figure label="Amount received / प्राप्त राशि" value={inr(posted.amount)} emphasis="paid" />
        {posted.remaining ? (
          <Figure label="Balance left / शेष बकाया" value={inr(posted.remaining)} emphasis={(toPaise(posted.remaining) ?? 0n) > 0n ? "due" : "total"} />
        ) : null}
      </dl>
      <div className="flex flex-wrap gap-2">
        {settled ? (
          <Button
            ref={printRef}
            size="lg"
            className="min-w-56 cursor-pointer text-base"
            onClick={() =>
              void printReceipt(posted.paymentId, "both").catch((error: unknown) =>
                toast.error(formatApiError(error, "Could not open the receipt"))
              )
            }
          >
            <Printer aria-hidden className="size-5" /> Print receipt / रसीद प्रिंट
          </Button>
        ) : null}
        <Button size="lg" variant={settled ? "outline" : "default"} className="cursor-pointer text-base" onClick={onNew}>
          <Plus aria-hidden className="size-5" /> Next consumer / अगला उपभोक्ता
        </Button>
        <Link href={`/collections/ledger?surveyId=${surveyId}`} className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "cursor-pointer")}>
          <BookOpen aria-hidden className="size-4" /> View ledger
        </Link>
      </div>
      {settled ? (
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">One copy only, PDF, and how the payment was applied</summary>
          <div className="space-y-3 border-t p-3">
            <ReceiptActions paymentId={posted.paymentId} receiptNumber={posted.receiptNumber} />
            {posted.taxSummary?.length ? <TaxSummaryTable lines={posted.taxSummary} caption="Each tax after this payment" /> : null}
            {posted.allocations?.length ? <AllocationTable lines={posted.allocations} caption="How the payment was applied" /> : null}
          </div>
        </details>
      ) : null}
    </div>
  )
}

function sumMoneyStrings(...values: string[]): string {
  return paiseToString(values.reduce((sum, value) => sum + (toPaise(value) ?? 0n), 0n))
}

const CARDS: Array<{ key: keyof Summary; label: string; money?: boolean }> = [
  { key: "currentYearDemand", label: "Current-year demand / चालू वर्ष", money: true },
  { key: "previousArrears", label: "Previous arrears / पूर्व बकाया", money: true },
  { key: "totalPayable", label: "Total payable / कुल देय", money: true },
  { key: "totalCollected", label: "Collected / संग्रहीत", money: true },
  { key: "totalOutstanding", label: "Outstanding / बकाया", money: true },
  { key: "todayOfflineAmount", label: "Today's counter collection", money: true },
  { key: "propertiesWithDues", label: "Properties with dues" },
  { key: "partialPayments", label: "Partially paid / आंशिक" },
  { key: "fullyPaid", label: "Fully paid / पूर्ण भुगतान" },
]

function WardOverview({
  assessmentYearId,
  wards,
  canCollect,
  onCollect,
}: {
  assessmentYearId: string
  wards: Array<{ id: string; name: string }>
  canCollect: boolean
  onCollect: (surveyId: string) => void
}) {
  const [wardId, setWardId] = React.useState("")
  const [search, setSearch] = React.useState("")
  const [status, setStatus] = React.useState("")
  const [page, setPage] = React.useState(1)
  const params = new URLSearchParams({ assessmentYearId, page: String(page), pageSize: "20" })
  if (wardId) params.set("wardId", wardId)
  if (search.trim()) params.set("search", search.trim())
  if (status) params.set("status", status)

  const summary = useQuery({
    queryKey: ["collection-summary", assessmentYearId, wardId],
    enabled: Boolean(assessmentYearId),
    queryFn: () => {
      const qs = new URLSearchParams({ assessmentYearId })
      if (wardId) qs.set("wardId", wardId)
      return api.get<Summary>(`/api/v1/collections/summary?${qs}`).then((res) => res.data)
    },
  })
  const list = useQuery({
    queryKey: ["collection-properties", params.toString()],
    enabled: Boolean(assessmentYearId),
    queryFn: () =>
      api
        .get<{ items: PropertyRow[]; meta: { page: number; totalPages: number; total: number } }>(
          `/api/v1/collections/properties?${params}`
        )
        .then((res) => res.data),
  })

  return (
    <Panel title="Collection overview / संग्रह सारांश" description="Totals from posted payments and published demands for the selected year.">
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          {CARDS.map((card) => (
            <div key={card.key} className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{card.label}</dt>
              <dd className="mt-0.5 text-base font-semibold tabular-nums sm:text-lg">
                {summary.isLoading
                  ? "…"
                  : card.money
                    ? inr(summary.data?.[card.key] as string)
                    : String(summary.data?.[card.key] ?? "—")}
              </dd>
            </div>
          ))}
        </dl>
        {summary.isError ? <ErrorBlock error={summary.error} onRetry={() => void summary.refetch()} /> : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="overview-ward" label="Ward / वार्ड">
            {(props) => (
              <select {...props} className={selectClass} value={wardId} onChange={(e) => { setWardId(e.target.value); setPage(1) }}>
                <option value="">All wards</option>
                {wards.map((ward) => (
                  <option key={ward.id} value={ward.id}>{ward.name}</option>
                ))}
              </select>
            )}
          </Field>
          <Field id="overview-search" label="Property or owner">
            {(props) => (
              <Input {...props} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} placeholder="Property ID, owner, house" />
            )}
          </Field>
          <Field id="overview-status" label="Payment status">
            {(props) => (
              <select {...props} className={selectClass} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }}>
                <option value="">All</option>
                <option value="UNPAID">Unpaid</option>
                <option value="PARTIAL">Partially paid</option>
                <option value="PAID">Paid</option>
                <option value="PENDING">Pending instrument</option>
              </select>
            )}
          </Field>
        </div>
        {list.isLoading ? <LoadingBlock rows={4} /> : null}
        {list.isError ? <ErrorBlock error={list.error} onRetry={() => void list.refetch()} /> : null}
        {list.data && list.data.items.length === 0 ? (
          <EmptyBlock title="No published demands match these filters" />
        ) : null}
        {list.data && list.data.items.length > 0 ? (
          <div className="relative overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">Properties with published demands</caption>
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="p-2 text-left font-medium">Property</th>
                  <th scope="col" className="p-2 text-left font-medium">Owner</th>
                  <th scope="col" className="p-2 text-left font-medium">Ward</th>
                  <th scope="col" className="p-2 text-right font-medium">Payable</th>
                  <th scope="col" className="p-2 text-right font-medium">Paid</th>
                  <th scope="col" className="p-2 text-right font-medium">Outstanding</th>
                  <th scope="col" className="p-2 text-left font-medium">Status</th>
                  <th scope="col" className="p-2 text-left font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((row) => (
                  <tr key={row.surveyId} className="border-t">
                    <td className="p-2 font-mono text-xs">{row.propertyId}</td>
                    <td className="p-2">{row.ownerName ?? "—"}</td>
                    <td className="p-2">{row.wardName}</td>
                    <td className="p-2 text-right tabular-nums">{inr(row.payable)}</td>
                    <td className="p-2 text-right tabular-nums">{inr(row.collected)}</td>
                    <td className="p-2 text-right font-medium tabular-nums">{inr(row.outstanding)}</td>
                    <td className="p-2"><StatusBadge status={row.status} /></td>
                    <td className="p-2">
                      <div className="flex gap-1.5">
                        {canCollect && row.status !== "PAID" ? (
                          <Button type="button" size="sm" className="cursor-pointer" onClick={() => onCollect(row.surveyId)}>
                            Collect
                          </Button>
                        ) : null}
                        <Link
                          href={`/collections/ledger?surveyId=${row.surveyId}`}
                          className={cn(buttonVariants({ size: "sm", variant: "outline" }), "cursor-pointer")}
                          aria-label={`Ledger for ${row.propertyId}`}
                        >
                          Ledger
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button type="button" variant="outline" size="sm" className="cursor-pointer" disabled={page <= 1} onClick={() => setPage((c) => c - 1)}>
            Previous
          </Button>
          <span>
            Page {list.data?.meta.page ?? page} of {list.data?.meta.totalPages ?? 1}
            {list.data ? ` · ${list.data.meta.total} properties` : ""}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer"
            disabled={!list.data || page >= list.data.meta.totalPages}
            onClick={() => setPage((c) => c + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </Panel>
  )
}
