/** One crashing panel (or a bad item that slipped through) must not unmount the whole board. */
import { Component, type ErrorInfo, type ReactNode } from "react"

export class Boundary extends Component<{ name: string; children: ReactNode; className?: string; silent?: boolean }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[design-board] ${this.props.name} crashed`, error, info.componentStack)
  }
  render() {
    if (!this.state.error) return this.props.children
    // overlays and toolbar extras (collab, compare) just disappear instead of showing a card
    if (this.props.silent) return null
    return (
      <div className={this.props.className ?? "grid h-full place-items-center p-6"} role="alert">
        <div className="max-w-[320px] rounded-lg border border-line bg-panel p-4 text-2xs text-fg-2 shadow-pop">
          <div className="mb-1 text-xs font-semibold text-fg">{this.props.name} failed to render</div>
          <div className="mb-3 break-words font-mono text-[10.5px] text-fg-3">{this.state.error.message}</div>
          <button type="button" className="inline-flex h-7 items-center rounded-md bg-accent px-2.5 font-semibold text-on-accent hover:bg-accent-hover" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    )
  }
}
