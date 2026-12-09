import { HelpCircle } from 'lucide-react'

interface TooltipHintProps {
  text: string
}

function TooltipHint({ text }: TooltipHintProps) {
  return (
    <span className="relative group inline-flex items-center ml-1">
      <HelpCircle size={14} className="text-gray-400 cursor-help" />
      {/* 隐藏时用 display 收起而不是只降透明度：
          opacity-0 的绝对定位气泡仍参与滚动溢出计算，贴在页面底部的触发点
          会凭空撑出 65px 的纵向滚动区域。 */}
      <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 hidden group-hover:block px-3 py-2 bg-gray-800 text-white text-xs rounded-lg pointer-events-none whitespace-pre-line z-50 w-64 text-center shadow-lg">
        {text}
        <div className="absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 bg-gray-800 rotate-45" />
      </div>
    </span>
  )
}

export default TooltipHint
