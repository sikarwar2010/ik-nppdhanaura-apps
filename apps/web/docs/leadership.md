# Leadership (Chairman / Executive Officer)

Single source: `content/people.ts`. The homepage leadership section, `/administration`, the
search index and metadata all read from it — never hard-code names elsewhere.

## Current officials (updated 2026-12-10)

| id | Hindi | English | Designation |
| --- | --- | --- | --- |
| `chairman` | श्री अरविंद संगल | Arvind Sangal | अध्यक्ष / Chairman |
| `executive-officer` | श्री विनोद कुमार सोलंकी | Vinod Kumar Solanki | अधिशासी अधिकारी / Executive Officer (E.O.) |

The former officials' photographs and welcome messages were removed: they must not appear under the
new names. Cards show a neutral "photograph to be published" placeholder until photos are confirmed.
`content/content.test.ts` locks these names and fails if an old photo or message is reattached.

## Publishing the photographs (pending confirmation)

Two portraits were supplied (`WhatsApp Image 2026-12-09 at 9.44.53 PM` and `… 9.46.16 PM`).
**Which photo shows which official has not been confirmed** — do not assign them by appearance
or file name. Once the office confirms:

1. Copy the optimized 4:5 WebP into `public/media/leadership/` as `chairman.webp` /
   `executive-officer.webp` (crop: centred head-and-shoulders, never upscaled, no retouching).
   - 9.46.16 PM → 800×1000 WebP (≈27 KB).
   - 9.44.53 PM → source is only 244×295 px; ask the office for the original file — it will look
     soft at card size.
2. In `content/people.ts` add to the person:
   ```ts
   photo: {
     src: "/media/leadership/chairman.webp",
     width: 800,
     height: 1000,
     alt: { hi: "अध्यक्ष श्री अरविंद संगल का चित्र", en: "Portrait of Chairman Arvind Sangal" },
   },
   photoPosition: "center 20%",
   ```
3. `pnpm test` (the media-exists test checks the file) and review `/` and `/administration` at
   360 / 768 / 1440 px.
