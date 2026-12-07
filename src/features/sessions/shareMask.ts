/**
 * 分享信息 secret 脱敏（v1.4 遗留交付）。
 * 纯函数，不依赖 React / IPC，便于独立单测。
 */
export function maskSecret(secret: string | null | undefined): string | null {
  // null / undefined / 空串 → null，调用方据此不渲染 secret 行
  if (!secret) return null
  // 长度 > 8：保留前 4 与后 4，中间固定 4 个掩码字符
  if (secret.length > 8) return `${secret.slice(0, 4)}••••${secret.slice(-4)}`
  // 短 secret（1..8）全掩码，不泄露任何明文
  return '••••••••'
}
