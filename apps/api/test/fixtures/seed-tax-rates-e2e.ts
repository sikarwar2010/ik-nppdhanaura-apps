/**
 * Test fixture: publishes one sample rate table for every ward and every
 * ACTIVE assessment year that has none. The rates are made up. Refuses to run
 * unless DATABASE_URL names a disposable database ending in "_it".
 *
 *   DATABASE_URL=…/npdh_it pnpm exec tsx test/fixtures/seed-tax-rates-e2e.ts
 */
import { AuditService } from "../../src/audit/audit.service"
import { PrismaService } from "../../src/prisma/prisma.service"
import { TaxConfigsService } from "../../src/tax-configs/tax-configs.service"

const RATE: Record<string, number> = {
  PAKKA_BUILDING_WITH_RCC_ROOF: 1,
  TIN_SHED: 0.75,
  KACCHA_BUILDING: 0.5,
  OPEN_LAND: 0.25,
  UNDER_CONSTRUCTION: 0.25,
}

async function main() {
  const name = new URL((process.env.DATABASE_URL ?? "").replace(/^postgres(ql)?:/, "http:")).pathname.slice(1)
  if (!name.endsWith("_it")) throw new Error(`Refusing to seed "${name}": use a disposable database whose name ends in _it`)
  const prisma = new PrismaService()
  await prisma.$connect()
  const configs = new TaxConfigsService(prisma, new AuditService(prisma))
  const entries = (code: string) =>
    prisma.referenceEntry.findMany({ where: { category: { code }, status: "ACTIVE" }, include: { yearProfile: true } })
  const [zones, constructions, years, wards, admin] = await Promise.all([
    entries("TAX_RATE_ZONE"),
    entries("CONSTRUCTION_TYPE"),
    entries("ASSESSMENT_YEAR"),
    prisma.ward.findMany(),
    prisma.user.findFirstOrThrow({ orderBy: { createdAt: "asc" } }),
  ])
  let published = 0
  for (const year of years) {
    if (year.yearProfile?.status === "CLOSED") continue
    for (const ward of wards) {
      const draft = await configs.createDraft({ wardId: ward.id, assessmentYearId: year.id }, admin.id)
      if (draft.status === "PUBLISHED") continue
      await configs.upsertCells(
        draft.id,
        zones.flatMap((zone, z) =>
          constructions.map((construction) => ({
            roadWidthEntryId: zone.id,
            constructionEntryId: construction.id,
            annualRatePerSqFt: (RATE[construction.code] ?? 0.5) * (1 + z * 0.5),
          }))
        ),
        admin.id
      )
      await configs.publish(draft.id, { reason: "Sample rates for tests" }, admin.id)
      published++
    }
  }
  console.log(`Published ${published} sample rate tables`)
  await prisma.$disconnect()
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
