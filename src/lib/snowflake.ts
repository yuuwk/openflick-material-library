import { config } from './config'

export function generator(datacenterId: number, workerId: number, epoch: number) {
  const node = BigInt((datacenterId << 5) | workerId) << 12n
  let last = -1,
    sequence = 0
  return (now = Date.now()) => {
    if (now < last || now < epoch) throw new Error('系统时间回退，请检查时钟')
    if (now - epoch >= 2 ** 41) throw new Error('雪花 ID 时间戳溢出')
    sequence = last === now ? sequence + 1 : 0
    if (sequence > 4095) throw new Error('毫秒内 ID 序列已用尽')
    last = now
    return (BigInt(now - epoch) << 22n) | node | BigInt(sequence)
  }
}
const scope = globalThis as typeof globalThis & { materialIdGenerator?: ReturnType<typeof generator> }
const { datacenterId, workerId, epoch } = config.snowflake
export const nextId = (scope.materialIdGenerator ??= generator(
  datacenterId,
  workerId === '' ? (process.env.MATERIAL_WORKER === '1' ? 2 : 1) : workerId,
  epoch,
))
