#!/usr/bin/env node
// Design Board CLI shim: runs the TypeScript CLI through tsx (no build step for the Node side).
import { register } from "tsx/esm/api"
register()
await import("../src/cli/index.ts")
