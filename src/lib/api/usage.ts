import { db } from '../db'
import { json } from '../http'
import { pageParams } from '../material-library/contracts'
import type { User } from '../auth'

export async function usage(request: Request, user: User) {
  const { page, pageSize, skip } = pageParams(new URL(request.url).searchParams)
  const where = { userId: user.userId, status: 'completed' }
  const [items, summary] = await db.$transaction([
    db.materialModelCall.findMany({
      where,
      select: {
        id: true,
        model: true,
        billingName: true,
        createdAt: true,
        inputTokens: true,
        outputTokens: true,
        costCNY: true,
      },
      orderBy: { id: 'desc' },
      take: pageSize,
      skip,
    }),
    db.materialModelCall.aggregate({
      where,
      _count: true,
      _sum: { inputTokens: true, outputTokens: true, costCNY: true },
    }),
  ])
  return json({
    items,
    page,
    total: summary._count,
    totalPages: Math.ceil(summary._count / pageSize),
    summary: summary._sum,
  })
}
