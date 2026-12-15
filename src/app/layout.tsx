import './globals.css'
import type { Metadata } from 'next'
export const metadata: Metadata = {
  title: '物料库 · OpenFlick',
  description: '为项目收集物料、整理参考和管理资产。',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
