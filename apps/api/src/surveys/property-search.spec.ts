import { likeLiteral, parsePropertySearch, propertySearchSql } from "./property-search"

const where = (text: string, includeMobile = true) =>
  propertySearchSql(parsePropertySearch(text)!, { includeMobile }).where

describe("property search terms", () => {
  it("a short number is a house or parcel number, never part of the ID", () => {
    for (const text of ["24", "49", "4", "249044"]) {
      const term = parsePropertySearch(text)!
      expect(term.isPropertyId).toBe(false)
      expect(where(text).sql).not.toContain("surveyId")
    }
    expect(parsePropertySearch("24")!.parcelNo).toBe("000024")
  })

  it("recognises full and partial property IDs", () => {
    expect(parsePropertySearch("249044-011-000024-001-R")!.isPropertyId).toBe(true)
    expect(parsePropertySearch("011-000024")!.isPropertyId).toBe(true)
  })

  it("reads mobile numbers however they are typed", () => {
    for (const text of ["9876543210", "98765 43210", "+91 98765 43210", "०९८७६५४३२१०"]) {
      expect(parsePropertySearch(text)!.mobile).toBe("9876543210")
    }
  })

  it("does not search mobile numbers for staff who may not see them", () => {
    expect(where("9876543210", false).sql).not.toContain("mobile")
  })

  it("treats wildcards as ordinary characters", () => {
    expect(likeLiteral("50%_a")).toBe("50\\%\\_a")
    expect(where("%%").values).toContain("%\\%\\%%")
  })

  it("ignores blank input", () => {
    expect(parsePropertySearch("   ")).toBeNull()
  })
})
