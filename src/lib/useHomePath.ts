/**
 * 当前用户 home 目录（用于路径展示脱敏）。
 *
 * - 首次调用时通过 Tauri `homeDir()` 读取一次，模块级缓存 Promise；
 * - 非 Tauri 环境（浏览器 E2E 降级）或读取失败时返回 ''，
 *   此时 `tildifyPath(path, '')` 原样返回路径。
 */
import { useEffect, useState } from 'react'
import { homeDir } from '@tauri-apps/api/path'
import { isTauri } from './ipc'

let homePathPromise: Promise<string> | null = null

function loadHomePath(): Promise<string> {
  if (!homePathPromise) {
    if (!isTauri()) {
      // 浏览器降级：环境不会变，缓存空值即可
      homePathPromise = Promise.resolve('')
    } else {
      homePathPromise = Promise.resolve()
        .then(() => homeDir())
        .catch(() => {
          // 读取失败不缓存，后续挂载可以重试
          homePathPromise = null
          return ''
        })
    }
  }
  return homePathPromise
}

export function useHomePath(): string {
  const [homePath, setHomePath] = useState('')

  useEffect(() => {
    let cancelled = false
    loadHomePath().then((home) => {
      if (!cancelled) setHomePath(home)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return homePath
}
