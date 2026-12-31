/**
 * Native node registry: NativeNodeData.render → component. The canvas renders
 * <Component node={node} {...node.props} /> at the node's world rect (w × h, zoom applied by the canvas).
 * Components must be static-size (fill exactly w × h) and cheap to re-render.
 *
 * Keys:
 *   page.header, group.header                         shared headings
 *   overview.cover                                    Overview page
 *   foundations.colors {group}, foundations.added,
 *   foundations.type, .radius, .shadow, .spacing      Foundations page
 *   audit.headline {page}, audit.colors, .clusters, .type, .fontSizes, .radius, .shadow, .spacing,
 *   audit.contrast {clips}, audit.mark, audit.source  Audit page
 *   references.notes {notes}                          References page
 *   pick.bar {group, option}                          the bar over an option (Choose page)
 *   screens.columns {cols}                            column headers of a screens section (zoomed out)
 */
import type { ComponentType } from "react"
import "@fontsource-variable/inter"
import type { NativeNodeData } from "../store/contract"
import { GroupHeader, PageHeader } from "./native/common"
import { CoverBoard } from "./native/overview-board"
import { AddedTokensBoard, ColorGroupBoard, RadiusBoard, ShadowBoard, SpacingBoard, TypeBoard } from "./native/foundations-boards"
import {
  AuditHeadline,
  ClustersBoard,
  ColorCensusBoard,
  ContrastBoard,
  ContrastMark,
  FontSizesBoard,
  RadiusCensusBoard,
  ShadowCensusBoard,
  SourceBoard,
  SpacingCensusBoard,
  TypeCensusBoard,
} from "./native/audit-boards"
import { ReferenceNotes } from "./native/reference-notes"
import { ScreenColumns } from "./native/screen-columns"
import { PickBar } from "../designs/PicksPanel"
import { WorkBarNode } from "../designs/work"

export type NativeComponent = ComponentType<{ node: NativeNodeData } & Record<string, unknown>>

// Each board declares its own (narrower) props; the canvas passes node.props through untyped.
const reg = (c: unknown) => c as NativeComponent

export const nativeRegistry: Record<string, NativeComponent> = {
  "page.header": reg(PageHeader),
  "group.header": reg(GroupHeader),
  "overview.cover": reg(CoverBoard),
  "foundations.colors": reg(ColorGroupBoard),
  "foundations.added": reg(AddedTokensBoard),
  "foundations.type": reg(TypeBoard),
  "foundations.radius": reg(RadiusBoard),
  "foundations.shadow": reg(ShadowBoard),
  "foundations.spacing": reg(SpacingBoard),
  "audit.headline": reg(AuditHeadline),
  "audit.colors": reg(ColorCensusBoard),
  "audit.clusters": reg(ClustersBoard),
  "audit.type": reg(TypeCensusBoard),
  "audit.fontSizes": reg(FontSizesBoard),
  "audit.radius": reg(RadiusCensusBoard),
  "audit.shadow": reg(ShadowCensusBoard),
  "audit.spacing": reg(SpacingCensusBoard),
  "audit.contrast": reg(ContrastBoard),
  "audit.mark": reg(ContrastMark),
  "audit.source": reg(SourceBoard),
  "references.notes": reg(ReferenceNotes),
  "screens.columns": reg(ScreenColumns),
  "pick.bar": reg(PickBar),
  "work.bar": reg(WorkBarNode),
}
