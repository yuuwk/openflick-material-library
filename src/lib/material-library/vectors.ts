import { Prisma } from '@/generated/prisma/client'
import { db } from '../db'
import { config } from '../config'
import { vectorLiteral } from './models'

export async function upsertVector(tx: Prisma.TransactionClient, id: bigint, vector: number[], hash: string) {
  await tx.$executeRaw`INSERT INTO vector_record(material_id, vector, embedding_model, content_hash)
    VALUES (${id},${vectorLiteral(vector)}::vector,${config.embedding.model},${hash})
    ON CONFLICT (material_id) DO UPDATE SET vector=EXCLUDED.vector,embedding_model=EXCLUDED.embedding_model,
      content_hash=EXCLUDED.content_hash,updated_at=NOW()`
}
export async function searchVectors(vector: number[], dramaId: bigint, ids: bigint[], limit: number) {
  if (!ids.length) return []
  return db.$queryRaw<Array<{ id: bigint; score: number }>>`
    SELECT m.id, 1-(v.vector <=> ${vectorLiteral(vector)}::vector) AS score
    FROM vector_record v JOIN library_material m ON v.material_id=m.id AND v.content_hash=m.content_hash
    WHERE v.embedding_model=${config.embedding.model} AND m.drama_id=${dramaId}
    AND m.id = ANY(${ids}::bigint[]) AND m.status=0 AND m.processing_status='completed'
    ORDER BY v.vector <=> ${vectorLiteral(vector)}::vector LIMIT ${limit}`
}
