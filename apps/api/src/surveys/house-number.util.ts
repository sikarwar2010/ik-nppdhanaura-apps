import { DHANAURA_IMPORT_LAYOUT, readImportLayout } from "../imports/dhanaura-gis-map"

/**
 * The ward workbooks hold two numbers: the new house number, saved in
 * `presentHouseNo`, and the old one, saved in `houseNo` (the surveyor writes
 * "new" there for a house that never had one). Documents must show the new
 * number. For other records `houseNo` is the property's own number and
 * `presentHouseNo` belongs to the owner's postal address.
 */
export function propertyHouseNumbers(survey: {
  houseNo?: string | null
  presentHouseNo?: string | null
  sourceExtras?: unknown
}): { houseNo: string | null; oldHouseNo: string | null } {
  const own = meaningful(survey.houseNo)
  if (readImportLayout(survey.sourceExtras) !== DHANAURA_IMPORT_LAYOUT) {
    return { houseNo: own, oldHouseNo: null }
  }
  const current = meaningful(survey.presentHouseNo)
  if (!current) return { houseNo: own, oldHouseNo: null }
  return { houseNo: current, oldHouseNo: own }
}

function meaningful(value: string | null | undefined): string | null {
  const text = value?.trim() ?? ""
  return !text || /^(new|नया|0|-)$/i.test(text) ? null : text
}
