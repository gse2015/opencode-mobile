import { create } from "zustand"
import { checkForUpdates, installUpdate } from "../lib/updates"

export type UpdateStatus =
  | "unknown"
  | "checking"
  | "available"
  | "current"
  | "unreachable"
  | "downloading"
  | "error"

interface UpdatesState {
  status: UpdateStatus
  // Version label from the pending update's manifest metadata (null until a
  // check finds an update).
  version: string | null
  message: string | null
  error: string | null
  check: () => Promise<void>
  install: () => Promise<void>
}

export const useUpdates = create<UpdatesState>((set) => ({
  status: "unknown",
  version: null,
  message: null,
  error: null,

  check: async () => {
    set({ status: "checking", error: null })
    const r = await checkForUpdates()
    if (r.available) return set({ status: "available", version: r.version, message: r.message })
    if (r.transient) return set({ status: "unreachable", version: null, message: null })
    return set({ status: "current", version: null, message: null })
  },

  install: async () => {
    set({ status: "downloading", error: null })
    const r = await installUpdate()
    if (r.ok) return // reloadAsync() restarts the JS runtime — state is discarded
    set({ status: "error", error: r.error })
  },
}))
