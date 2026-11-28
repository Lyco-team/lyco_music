/**
 * 零信任 DTO（lyco_dev: 只接受明确强类型输入，拒绝未声明字段）。
 *
 * 同步文档的 payload 是客户端提交的原始数据 —— 这里在 HTTP 边界做严格校验，
 * 脏数据（错误类型 / 超长 ID / 未声明字段）直接 400，不进入推荐模型。
 * 注意：真实同步文档字段很多，这里用 passthrough 保留其它业务字段，
 * 但对「算法实际消费的字段」逐一强类型校验。
 */
import { z } from '../vendor/zod/index.js'

const ItemId = z.union([z.string().max(256), z.number()]).describe('曲目 id')

/** 算法消费的曲目字段（rule-of-4 例外：外部同步协议 DTO，字段由契约决定） */
export const SongDto = z.object({
  source: z.string().max(32).optional(),
  songmid: ItemId.optional(),
  id: ItemId.optional(),
  name: z.string().max(512).optional(),
  singer: z.string().max(512).optional(),
  artist: z.string().max(512).optional(),
  addedAt: z.number().finite().optional(),
  playedAt: z.number().finite().optional(),
  playCount: z.number().int().nonnegative().optional(),
}).passthrough()

export const SyncPayloadDto = z.object({
  favorites: z.array(SongDto).max(100_000).optional(),
  history: z.array(SongDto).max(100_000).optional(),
  playlists: z.array(z.object({ items: z.array(SongDto).max(100_000).optional() }).passthrough()).max(10_000).optional(),
  dislikes: z.array(z.string().max(256)).max(100_000).optional(),
}).passthrough()

/** 一份同步文档（rule-of-4 例外：外部 DTO） */
export const SyncDocumentDto = z.object({
  license_key: z.string().min(1).max(256),
  payload: SyncPayloadDto.optional(),
}).strict()

export const RefreshBodyDto = z.array(SyncDocumentDto).max(1_000_000)

/** 查询参数（强类型 + 边界） */
export const DailyQueryDto = z.object({
  user: z.string().min(1).max(256),
  limit: z.coerce.number().int().positive().optional(),
})

export const SimilarQueryDto = z.object({
  seed: z.string().min(1).max(300),
  user: z.string().max(256).optional(),
  limit: z.coerce.number().int().positive().optional(),
})

export type SyncDocumentInput = z.infer<typeof SyncDocumentDto>
export type SongInput = z.infer<typeof SongDto>
