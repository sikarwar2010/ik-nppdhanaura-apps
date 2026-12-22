import type { Prisma } from "@prisma/client"

import { parsePropertySearch } from "./property-search"

/**
 * Survey list search. Short numbers match house and parcel numbers, not the
 * property ID, whose fixed prefix contains most of them (see property-search).
 */
export function buildSurveySearchOr(
  search: string
): Prisma.SurveyWhereInput[] {
  const term = parsePropertySearch(search)
  if (!term) return []
  const text = term.text
  const or: Prisma.SurveyWhereInput[] = []

  if (term.isPropertyId) {
    or.push(
      { surveyId: { contains: text, mode: "insensitive" } },
      { surveyId: { equals: text, mode: "insensitive" } }
    )
  }
  if (term.number) {
    if (term.parcelNo) {
      const house = term.number.replace(/^0+(?=\d)/, "")
      or.push(
        { parcelNo: { equals: term.parcelNo, mode: "insensitive" } },
        { presentHouseNo: { equals: house } },
        { houseNo: { equals: house } }
      )
      if (house.length >= 2) or.push({ presentHouseNo: { startsWith: house } })
    }
    if (term.mobile) or.push({ mobile: { contains: term.mobile } })
    return or
  }
  or.push(
    { ownerName: { contains: text, mode: "insensitive" } },
    { ownerFatherName: { contains: text, mode: "insensitive" } },
    { locality: { contains: text, mode: "insensitive" } },
    { presentHouseNo: { equals: text, mode: "insensitive" } },
    { houseNo: { equals: text, mode: "insensitive" } }
  )
  return or
}
