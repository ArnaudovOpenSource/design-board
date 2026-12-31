import type { StateCreator } from "zustand"
import type { Store } from "../contract"

/** A slice creator over the full store (slices may read/call each other through get()). */
export type SliceCreator<S> = StateCreator<Store, [], [], S>
