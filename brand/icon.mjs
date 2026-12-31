// Draws brand/artwork.png and artwork-dark.png (the full squares, no corners) into the pictures the board uses: node brand/icon.mjs
import sharp from "sharp"
import { fileURLToPath } from "node:url"

const at = (path) => fileURLToPath(new URL(path, import.meta.url))

// The Mac icon grid: a body of 824 in 1024, corner 185, a soft shadow and a hairline so each canvas keeps its edge on its own background.
const BODY = 824
const shape = (extra) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${BODY}" height="${BODY}"><rect ${extra}/></svg>`)
const body = (art, line) =>
  sharp(at(art))
    .resize(BODY, BODY)
    .composite([
      { input: shape(`x="1.5" y="1.5" width="821" height="821" rx="184" fill="none" ${line} stroke-width="3"`) },
      { input: shape(`width="824" height="824" rx="185.4"`), blend: "dest-in" },
    ])
    .png()
    .toBuffer()
const shadow = await sharp(
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect x="100" y="112" width="824" height="824" rx="185.4" fill-opacity=".3"/></svg>`),
)
  .blur(12)
  .png()
  .toBuffer()
for (const [art, line, icon] of [
  ["artwork.png", `stroke="#1e1e1e" stroke-opacity=".13"`, "icon.png"],
  ["artwork-dark.png", `stroke="#fff" stroke-opacity=".16"`, "icon-dark.png"],
])
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: shadow }, { input: await body(art, line), left: 100, top: 100 }])
    .png()
    .toFile(at(icon))

// Phones cut the corners themselves, and a web page can give them only one.
await sharp(at("artwork.png")).resize(180, 180).removeAlpha().png().toFile(at("../src/app/touch-icon.png"))
