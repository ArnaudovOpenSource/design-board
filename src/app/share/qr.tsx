/** A QR code as one SVG path (dark modules on a white tile — scanners need the contrast in any chrome). */
import { useMemo } from "react"
import { encode } from "uqr"

export function QrCode({ text, size = 132, label }: { text: string; size?: number; label: string }) {
  const { d, n } = useMemo(() => {
    const qr = encode(text, { ecc: "M", border: 2 })
    let path = ""
    qr.data.forEach((row, y) => {
      let x = 0
      while (x < row.length) {
        if (!row[x]) {
          x++
          continue
        }
        // one horizontal run per path segment keeps the path short
        const start = x
        while (x < row.length && row[x]) x++
        path += `M${start} ${y}h${x - start}v1h${start - x}z`
      }
    })
    return { d: path, n: qr.size }
  }, [text])
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="block rounded-md" style={{ background: "#fff" }}>
      <path d={d} fill="#111" />
    </svg>
  )
}
