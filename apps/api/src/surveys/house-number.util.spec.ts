import { propertyHouseNumbers } from "./house-number.util"

const gis = { importLayout: "dhanaura-gis" }

describe("propertyHouseNumbers", () => {
  it("shows the new number and keeps the old one beside it", () => {
    expect(
      propertyHouseNumbers({ houseNo: "84", presentHouseNo: "643", sourceExtras: gis })
    ).toEqual({ houseNo: "643", oldHouseNo: "84" })
  })

  it('never prints the surveyor\'s "new" marker as a house number', () => {
    expect(
      propertyHouseNumbers({ houseNo: "new", presentHouseNo: "24", sourceExtras: gis })
    ).toEqual({ houseNo: "24", oldHouseNo: null })
  })

  it("does not mistake an owner's postal address for the property", () => {
    expect(
      propertyHouseNumbers({ houseNo: "12", presentHouseNo: "9", sourceExtras: null })
    ).toEqual({ houseNo: "12", oldHouseNo: null })
  })
})
