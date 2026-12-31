import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@fontsource-variable/inter"
import "@xyflow/react/dist/base.css"
import "./styles.css"
import { App } from "./App"
import { useStore } from "./store"
import { getCanvas } from "./canvas/controller"
import { useLive } from "./canvas/live"

// dev-only handle for end-to-end scripts (window.__loupe.store.getState(), .canvas()?.setViewport(…))
if (import.meta.env.DEV) Object.assign(window, { __loupe: { store: useStore, canvas: getCanvas, live: useLive } })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
