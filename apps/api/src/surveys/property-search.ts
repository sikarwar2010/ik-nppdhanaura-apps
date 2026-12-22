import { Prisma } from "@prisma/client"
import { normalizeParcelNo } from "@workspace/types"

/**
 * How a typed search term is matched to a property. Shared by the counter
 * search and the dues list so both find the same property.
 *
 * Every property ID starts with the same body code (249044) and ward number,
 * so a short number is never looked for inside the ID: "24" or "49" would
 * match every property in town. A short number is a house, parcel or mobile
 * number; an ID is recognised by its dashes or its length.
 */
export type PropertySearchTerm = {
  text: string
  /** Looks like an ID: contains a dash, or is a long run of digits. */
  isPropertyId: boolean
  /** Digits only, after converting Devanagari digits. */
  number: string | null
  parcelNo: string | null
  mobile: string | null
}

const SHORTEST_ID = 7

export function parsePropertySearch(raw: string): PropertySearchTerm | null {
  const text = raw
    .normalize("NFC")
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return null
  const compact = text.replace(/[\s+]/g, "")
  const number = /^\d+$/.test(compact) ? compact : null
  // 98765 43210, +91 98765 43210 and 09876543210 are the same number.
  const mobile =
    number && number.length >= 5
      ? number.length > 10
        ? number.slice(-10)
        : number
      : null
  return {
    text,
    isPropertyId:
      /^\d+(-\d+)+(-[a-z])?$/i.test(compact) ||
      (number !== null && number.length >= SHORTEST_ID && !/^[6-9]/.test(number)),
    number,
    parcelNo: number && number.length <= 6 ? normalizeParcelNo(number) : null,
    mobile,
  }
}

/** LIKE treats % and _ as wildcards; a typed one is an ordinary character. */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/**
 * SQL for the survey alias `s`: `where` selects matches, `rank` puts the
 * property the clerk most likely means first (0 is an exact house number).
 */
export function propertySearchSql(
  term: PropertySearchTerm,
  options: { includeMobile: boolean }
): { where: Prisma.Sql; rank: Prisma.Sql } {
  const exact = term.text.replace(/\s/g, "")
  const clauses: Array<{ rank: number; sql: Prisma.Sql }> = []
  const add = (rank: number, sql: Prisma.Sql) => clauses.push({ rank, sql })

  if (term.isPropertyId) {
    add(0, Prisma.sql`s."surveyId" ILIKE ${likeLiteral(exact)}`)
    add(1, Prisma.sql`s."surveyId" ILIKE ${`${likeLiteral(exact)}%`}`)
    add(2, Prisma.sql`s."surveyId" ILIKE ${`%${likeLiteral(exact)}%`}`)
  }
  if (term.number && term.number.length <= 6) {
    const house = term.number.replace(/^0+(?=\d)/, "")
    add(0, Prisma.sql`ltrim(s."presentHouseNo", '0') = ${house}`)
    add(1, Prisma.sql`s."parcelNo" = ${term.parcelNo}`)
    add(2, Prisma.sql`ltrim(s."houseNo", '0') = ${house}`)
    if (house.length >= 2) {
      add(5, Prisma.sql`s."presentHouseNo" LIKE ${`${house}%`}`)
    }
  } else {
    add(0, Prisma.sql`s."presentHouseNo" ILIKE ${likeLiteral(term.text)}`)
    add(2, Prisma.sql`s."houseNo" ILIKE ${likeLiteral(term.text)}`)
  }
  if (options.includeMobile && term.mobile) {
    add(1, Prisma.sql`s.mobile = ${term.mobile}`)
    add(4, Prisma.sql`s.mobile LIKE ${`%${term.mobile}%`}`)
  }
  if (!term.number) {
    const starts = `${likeLiteral(term.text)}%`
    const within = `%${likeLiteral(term.text)}%`
    add(2, Prisma.sql`s."ownerName" ILIKE ${starts}`)
    add(3, Prisma.sql`s."ownerName" ILIKE ${within}`)
    add(4, Prisma.sql`s."ownerFatherName" ILIKE ${within}`)
    add(5, Prisma.sql`s."sourceExtras"->>'previousOwnerName' ILIKE ${within}`)
    add(6, Prisma.sql`s.locality ILIKE ${within}`)
  }

  const ordered = [...clauses].sort((a, b) => a.rank - b.rank)
  return {
    where: Prisma.sql`(${Prisma.join(
      ordered.map((clause) => clause.sql),
      " OR "
    )})`,
    rank: Prisma.sql`CASE ${Prisma.join(
      ordered.map((clause) => Prisma.sql`WHEN ${clause.sql} THEN ${clause.rank}`),
      " "
    )} ELSE 9 END`,
  }
}
