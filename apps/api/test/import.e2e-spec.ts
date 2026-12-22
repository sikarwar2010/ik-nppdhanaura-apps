/**
 * Ward workbook import, property safety and reversal against a real
 * PostgreSQL database. Runs only with a disposable copy whose name ends in
 * "_it", because it imports the Ward 11 sample workbook into it:
 *
 *   COLLECTIONS_IT_DATABASE_URL=postgresql://…/npdh_it pnpm exec jest \
 *     --config ./test/jest-e2e.json test/import.e2e-spec.ts --forceExit
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"

import ExcelJS from "exceljs"

import { AuditService } from "../src/audit/audit.service"
import type { AuthUser } from "../src/auth/auth.decorators"
import { CollectionsService } from "../src/collections/collections.service"
import { PaymentSettlementService } from "../src/collections/payment-settlement.service"
import { DemandsService } from "../src/demands/demands.service"
import { ImportsService } from "../src/imports/imports.service"
import { PrismaService } from "../src/prisma/prisma.service"
import type { StorageService } from "../src/storage/storage.service"
import { SurveysService } from "../src/surveys/surveys.service"
import { TaxConfigsService } from "../src/tax-configs/tax-configs.service"
import { WardsService } from "../src/wards/wards.service"

const url = process.env.COLLECTIONS_IT_DATABASE_URL
const disposable = url ? new URL(url.replace(/^postgres(ql)?:/, "http:")).pathname.endsWith("_it") : false
const suite = disposable ? describe : describe.skip
const WARD_11 = join(__dirname, "../../../fixtures/gis/ward-11-gis.xlsx")

suite("ward import on a real database", () => {
  jest.setTimeout(120_000)
  let prisma: PrismaService
  let imports: ImportsService
  let surveys: SurveysService
  let wards: WardsService
  let collections: CollectionsService
  let demands: DemandsService
  let admin: AuthUser
  let ward: { id: string; code: string }
  const files = new Map<string, Buffer>()

  const upload = (buffer: Buffer, originalname = "Ward - 11.xlsx") =>
    imports.createUpload(
      { buffer, originalname, size: buffer.length, mimetype: "application/octet-stream" } as Express.Multer.File,
      admin
    )
  // The queue is bypassed: the worker calls the same method.
  const run = async (id: string) => {
    await imports.processJob(id)
    return prisma.importJob.findUniqueOrThrow({ where: { id } })
  }
  const inWard = () => prisma.survey.count({ where: { wardId: ward.id, deletedAt: null } })

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    prisma = new PrismaService()
    await prisma.$connect()
    const audit = new AuditService(prisma)
    const storage = {
      putObject: async (key: string, body: Buffer) => void files.set(key, body),
      getObject: async (key: string) => files.get(key)!,
    } as unknown as StorageService
    imports = new ImportsService(prisma, storage, audit)
    surveys = new SurveysService(prisma, audit, storage)
    wards = new WardsService(prisma, audit)
    demands = new DemandsService(prisma, audit, new TaxConfigsService(prisma, audit))
    collections = new CollectionsService(prisma, demands, audit, new PaymentSettlementService(demands))
    const user = await prisma.user.findFirstOrThrow({ orderBy: { createdAt: "asc" } })
    admin = {
      id: user.id,
      email: user.email,
      name: user.name,
      status: "ACTIVE",
      roles: ["SUPER_ADMIN"],
      permissions: ["survey:read", "survey:delete", "ward:manage"],
    } as AuthUser
    ward = await prisma.ward.findFirstOrThrow({ where: { number: 11 } })
    const first = await run((await upload(readFileSync(WARD_11))).id)
    expect(first.status).toBe("PARTIAL") // six rows need correcting in Excel
  })

  afterAll(async () => {
    await imports.onModuleDestroy()
    await prisma.$disconnect()
  })

  it("dry run saves nothing and every row is accounted for", async () => {
    const before = { surveys: await prisma.survey.count(), floors: await prisma.surveyFloor.count() }
    const report = await imports.dryRun((await upload(readFileSync(WARD_11))).id)
    expect({ surveys: await prisma.survey.count(), floors: await prisma.surveyFloor.count() }).toEqual(before)
    const c = report.counts
    expect(c.found).toBe(1390)
    expect(c.inserted + c.updated + c.unchanged + c.skipped + c.rejected + c.duplicatesInFile).toBe(c.found)
    expect(c.rejected).toBe(6)
    expect(report.issues.filter((i) => i.severity === "error").map((i) => i.rowNumber)).toEqual([310, 641, 646, 1202, 1287, 1288])
  })

  it("importing the same file again changes nothing", async () => {
    const before = await inWard()
    const job = await run((await upload(readFileSync(WARD_11))).id)
    expect(job.status).toBe("PARTIAL") // six rows need correcting in Excel
    expect((job.columnMapping as { summary: object }).summary).toMatchObject({ inserted: 0, updated: 0, unchanged: before })
    expect(await inWard()).toBe(before)
  })

  it("a failure part way leaves every property exactly as it was", async () => {
    const [a, b] = await prisma.survey.findMany({
      where: { wardId: ward.id, deletedAt: null, demands: { none: {} } },
      orderBy: { surveyId: "asc" },
      take: 2,
    })
    const names = [a!.ownerName, b!.ownerName]
    await prisma.survey.updateMany({ where: { id: { in: [a!.id, b!.id] } }, data: { ownerName: "गलत नाम" } })
    await prisma.$executeRawUnsafe(
      `create or replace function it_fail() returns trigger language plpgsql as $$ begin if new.id = '${b!.id}' then raise exception 'forced failure'; end if; return new; end $$`
    )
    await prisma.$executeRawUnsafe(`create trigger it_fail before update on survey for each row execute function it_fail()`)
    try {
      const job = await upload(readFileSync(WARD_11))
      await imports.processJob(job.id).catch(() => undefined)
      expect((await prisma.importJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("FAILED")
      const after = await prisma.survey.findMany({ where: { id: { in: [a!.id, b!.id] } } })
      expect(after.map((row) => row.ownerName)).toEqual(["गलत नाम", "गलत नाम"])
    } finally {
      await prisma.$executeRawUnsafe(`drop trigger it_fail on survey`)
      await prisma.$executeRawUnsafe(`drop function it_fail()`)
    }
    const retry = await run((await upload(readFileSync(WARD_11))).id)
    expect((retry.columnMapping as { summary: object }).summary).toMatchObject({ updated: 2, inserted: 0 })
    const fixed = await prisma.survey.findMany({ where: { id: { in: [a!.id, b!.id] } }, orderBy: { surveyId: "asc" } })
    expect(fixed.map((row) => row.ownerName)).toEqual(names)
  })

  it("a blank cell never erases a mobile number already saved", async () => {
    const saved = await prisma.survey.findFirstOrThrow({
      where: { wardId: ward.id, deletedAt: null, mobile: null, demands: { none: {} } },
    })
    await prisma.survey.update({ where: { id: saved.id }, data: { mobile: "9000000001" } })
    await run((await upload(readFileSync(WARD_11))).id)
    expect((await prisma.survey.findUniqueOrThrow({ where: { id: saved.id } })).mobile).toBe("9000000001")
    await prisma.survey.update({ where: { id: saved.id }, data: { mobile: null } })
  })

  it("warns when the file name and the sheet name different wards", async () => {
    const report = await imports.dryRun((await upload(readFileSync(WARD_11), "Ward - 19.xlsx")).id)
    expect(report.issues[0]?.message).toMatch(/19/)
    expect(report.wards.map((w) => w.wardNumber)).toEqual([11])
  })

  it("refuses a workbook that is not a ward survey", async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet("Sheet1").addRows([["a", "b"], [1, 2]])
    await expect(upload(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow()
  })

  it("only the first of two start requests runs", async () => {
    const job = await upload(readFileSync(WARD_11))
    const results = await Promise.allSettled([imports.start(job.id), imports.start(job.id)])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  })

  describe("a property with money recorded against it", () => {
    let survey: { id: string; surveyId: string }
    let yearId: string

    beforeAll(async () => {
      const category = await prisma.referenceCategory.findFirstOrThrow({ where: { code: "ASSESSMENT_YEAR" } })
      const code = "AY_2194_2195"
      const entry =
        (await prisma.referenceEntry.findFirst({ where: { categoryId: category.id, code } })) ??
        (await prisma.referenceEntry.create({
          data: { categoryId: category.id, code, name: "2194-2195", status: "ACTIVE", sortOrder: 9003 },
        }))
      await prisma.assessmentYearProfile.upsert({
        where: { referenceEntryId: entry.id },
        create: { referenceEntryId: entry.id, startsOn: new Date("2194-04-01"), endsOn: new Date("2195-03-31"), status: "ACTIVE" },
        update: {},
      })
      yearId = entry.id
      survey = await prisma.survey.findFirstOrThrow({
        where: { wardId: ward.id, deletedAt: null, status: "ACTIVE", demands: { none: {} }, payments: { none: {} } },
        orderBy: { surveyId: "desc" },
      })
      const years = await prisma.referenceEntry.findMany({
        where: { categoryId: category.id, code: { lte: code }, yearProfile: { isNot: null } },
      })
      for (const year of years) {
        const current = year.id === yearId
        await prisma.assessmentDemand.create({
          data: {
            surveyId: survey.id,
            wardId: ward.id,
            assessmentYearId: year.id,
            demandReference: `IMP-${Date.now().toString(36)}-${year.code}`,
            status: "PUBLISHED",
            source: current ? "CALCULATED" : "OPENING_BALANCE",
            balanceKind: current ? "COMPONENTS" : "CLOSING_ONLY",
            propertyTax: current ? "2400" : "0",
            waterTax: current ? "1800" : "0",
            drainageTax: "0",
            currentYearDemand: current ? "4200" : "0",
            verificationStatus: "VERIFIED",
            publishedAt: new Date(),
            publishedById: admin.id,
          },
        })
      }
    })

    const outstanding = async () =>
      (await collections.quote(survey.id, yearId, admin)).netOutstanding
    const pay = (mode: "CASH" | "CHEQUE", property: string, water: string, key: string) =>
      collections.collect(
        {
          surveyId: survey.id,
          assessmentYearId: yearId,
          amount: (Number(property) + Number(water)).toFixed(2),
          paymentMode: mode,
          reference: mode === "CASH" ? undefined : "CHQ-1",
          taxKind: "COMBINED",
          parts: { propertyTax: property, waterTax: water },
        } as Parameters<CollectionsService["collect"]>[0],
        admin,
        key
      )

    it("cannot be deleted", async () => {
      await expect(surveys.remove(survey.id, admin)).rejects.toMatchObject({
        response: { code: "PROPERTY_HAS_TAX_RECORDS" },
      })
      expect((await prisma.survey.findUniqueOrThrow({ where: { id: survey.id } })).deletedAt).toBeNull()
    })

    it("a cancelled cheque never moves the balance, and cannot be confirmed later", async () => {
      const cheque = await pay("CHEQUE", "1000", "0.00", `imp-chq-${Date.now()}`)
      expect(cheque.status).toBe("PENDING")
      expect(await outstanding()).toBe("4200.00")
      await collections.cancelPending(cheque.paymentId, { reason: "Returned unpaid" }, admin)
      expect(await outstanding()).toBe("4200.00")
      await expect(collections.cancelPending(cheque.paymentId, { reason: "Again please" }, admin)).rejects.toMatchObject({
        response: { code: "PAYMENT_NOT_PENDING" },
      })
      await expect(collections.confirm(cheque.paymentId, admin)).rejects.toThrow()
    })

    it("two people reversing one receipt reverse it once", async () => {
      const paid = await pay("CASH", "2400", "1000", `imp-cash-${Date.now()}`)
      expect(await outstanding()).toBe("800.00")
      const results = await Promise.allSettled([
        demands.reversePayment(paid.paymentId, { reason: "Entered twice" }, admin.id),
        demands.reversePayment(paid.paymentId, { reason: "Entered twice" }, admin.id),
      ])
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(await outstanding()).toBe("4200.00")
      const row = await prisma.payment.findUniqueOrThrow({ where: { id: paid.paymentId } })
      expect(row.receiptNumber).toBeTruthy()
      expect(row.reversalReason).toBe("Entered twice")
    })

    it("re-importing its ward keeps its demand and payments", async () => {
      const before = await prisma.payment.count({ where: { surveyId: survey.id } })
      await run((await upload(readFileSync(WARD_11))).id)
      expect(await outstanding()).toBe("4200.00")
      expect(await prisma.payment.count({ where: { surveyId: survey.id } })).toBe(before)
    })
  })

  it("clearing the ward keeps properties with tax records, and an import brings the rest back", async () => {
    const before = await inWard()
    const withMoney = await prisma.survey.count({
      where: { wardId: ward.id, deletedAt: null, OR: [{ demands: { some: {} } }, { payments: { some: {} } }] },
    })
    expect(withMoney).toBeGreaterThan(0)
    const cleared = await wards.clearSurveys(ward.id, { confirmWardCode: ward.code }, admin)
    expect(cleared).toMatchObject({ deletedCount: before - withMoney, keptWithTaxRecords: withMoney })
    expect(await inWard()).toBe(withMoney)
    await run((await upload(readFileSync(WARD_11))).id)
    expect(await inWard()).toBe(before)
  })

  it("search puts the exact house number first", async () => {
    const hits = await collections.search("24", admin, ward.id)
    expect(hits[0]?.houseNo).toBe("24")
  })
})
