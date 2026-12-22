import type { Person, TeamPortrait } from "./schema"
import { sourceProvenance } from "./site"

const home = sourceProvenance("index.php")

/**
 * Leadership as published on the source homepage (names, designations,
 * photographs and the two messages). The source's Chief Minister and Nagar
 * Vikas Minister "messages" were placeholder text, so no message is shown.
 */
export const people: Person[] = [
  {
    id: "chief-minister",
    name: { hi: "योगी आदित्यनाथ", en: "Yogi Adityanath" },
    designation: { hi: "मुख्यमंत्री, उत्तर प्रदेश", en: "Chief Minister, Uttar Pradesh" },
    photo: {
      src: "/media/source/leader-chief-minister-up.jpg",
      width: 410,
      height: 487,
      alt: { hi: "मुख्यमंत्री योगी आदित्यनाथ का चित्र", en: "Portrait of Chief Minister Yogi Adityanath" },
    },
    photoPosition: "center top",
    group: "patron",
    published: true,
    provenance: home,
  },
  {
    id: "nagar-vikas-minister",
    name: { hi: "श्री ए.के. शर्मा (अरविंद कुमार शर्मा)", en: "Shri Arvind Kumar Sharma (A. K. Sharma)" },
    designation: { hi: "नगर विकास मंत्री, उत्तर प्रदेश", en: "Nagar Vikas Minister, Uttar Pradesh" },
    photo: {
      src: "/media/source/leader-nagar-vikas-minister.jpg",
      width: 399,
      height: 300,
      alt: { hi: "नगर विकास मंत्री श्री ए.के. शर्मा का चित्र", en: "Portrait of Nagar Vikas Minister Shri A. K. Sharma" },
    },
    photoPosition: "center 20%",
    group: "patron",
    published: true,
    provenance: home,
  },
  {
    id: "chairman",
    name: { hi: "श्री अरविंद संगल", en: "Arvind Sangal" },
    designation: { hi: "अध्यक्ष, नगर पालिका परिषद धनौरा", en: "Chairman, Nagar Palika Parishad Dhanaura" },
    // Photograph intentionally omitted until the office confirms which of the
    // two supplied portraits is the Chairman (see docs/leadership.md). The
    // former Chairman's photo and message must not be shown under this name.
    photoPosition: "center top",
    group: "municipal",
    published: true,
    provenance: {
      verification: "office-confirmed",
      reviewNote: "Name and designation supplied by the project owner on 2026-12-10, replacing the former Chairman.",
    },
  },
  {
    id: "executive-officer",
    name: { hi: "श्री विनोद कुमार सोलंकी", en: "Vinod Kumar Solanki" },
    designation: {
      hi: "अधिशासी अधिकारी, नगर पालिका परिषद धनौरा",
      en: "Executive Officer (E.O.), Nagar Palika Parishad Dhanaura",
    },
    // Photograph pending confirmation, as above.
    photoPosition: "center top",
    group: "municipal",
    published: true,
    provenance: {
      verification: "office-confirmed",
      reviewNote: "Name and designation supplied by the project owner on 2026-12-10, replacing the former Executive Officer.",
    },
  },
]

/**
 * The two portraits supplied with this project:
 *   portrait-1: man in a light-yellow shirt against a light background
 *   portrait-2: man wearing glasses, a blue blazer and a checked shirt
 *
 * Copy the files to public/media/team/ with these names. Identities and roles
 * are NOT assumed: each card stays hidden until an administrator adds a
 * confirmed name and designation and sets `published: true`.
 */
export const teamPortraits: TeamPortrait[] = [
  {
    id: "portrait-1",
    photo: {
      src: "/media/team/portrait-1.jpg",
      width: 800,
      height: 1000,
      alt: { hi: "नगर पालिका टीम सदस्य का चित्र", en: "Portrait of a Nagar Palika team member" },
    },
    published: false,
    provenance: { verification: "office-confirmed", reviewNote: "Awaiting confirmed name and designation." },
  },
  {
    id: "portrait-2",
    photo: {
      src: "/media/team/portrait-2.jpg",
      width: 800,
      height: 1000,
      alt: { hi: "नगर पालिका टीम सदस्य का चित्र", en: "Portrait of a Nagar Palika team member" },
    },
    published: false,
    provenance: { verification: "office-confirmed", reviewNote: "Awaiting confirmed name and designation." },
  },
]
