import type { PartDTO } from '../../../../shared/types'

/**
 * Bubble 组件的统一 props。
 * `role` 只用于展示措辞（例如区分用户附件与工具产物），不改变任何数据语义。
 */
export interface PartBubbleProps {
  part: PartDTO
  role?: string
}
