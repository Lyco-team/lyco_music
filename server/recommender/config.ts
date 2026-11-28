/**
 * 配置加载器（lyco_dev: 配置与文案彻底外置 TOML，强类型反序列化，缺字段即报错）。
 * 用 zod 把 smol-toml 的宽松对象收敛为强类型 Config；任何非法值启动即失败。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from '../vendor/smol-toml/dist/index.js'
import { z } from '../vendor/zod/index.js'
import { RecommendError } from './errors.js'

const SignalSchema = z.object({
  favorite: z.number(),
  play: z.number(),
  skip: z.number(),
  dislike: z.number(),
})

const ConfigSchema = z.object({
  server: z.object({
    port: z.number().int().min(0).max(65535),
    host: z.string().min(1),
  }),
  model: z.object({
    half_life_days: z.number().positive(),
    cache_ttl_sec: z.number().positive(),
    max_limit: z.number().int().positive(),
    recall_multiplier: z.number().int().positive(),
    diversity_window: z.number().int().nonnegative(),
    signals: SignalSchema,
  }),
  limits: z.object({
    max_body_mb: z.number().positive(),
    request_timeout_ms: z.number().int().positive(),
  }),
})

/** rule-of-4 例外：配置镜像类型由 TOML + zod schema 决定字段数，不可硬拆 */
export type Config = z.infer<typeof ConfigSchema>

export function loadConfig(file: string): Config {
  let raw: unknown
  try {
    raw = parseToml(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw RecommendError.configInvalid(file, '<文件>', `无法解析：${e instanceof Error ? e.message : String(e)}`)
  }
  const parsed = ConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const field = first ? first.path.join('.') : '<未知>'
    throw RecommendError.configInvalid(file, field, first?.message ?? '未知校验错误')
  }
  return parsed.data
}

const DEFAULT_CONFIG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'config/recommend.toml',
)

export function loadDefaultConfig(): Config {
  return loadConfig(process.env.RECOMMEND_CONFIG ?? DEFAULT_CONFIG)
}
