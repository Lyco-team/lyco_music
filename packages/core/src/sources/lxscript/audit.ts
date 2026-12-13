/**
 * lx-music 音源脚本静态合规与安全审核器（零执行）
 *
 * 原则：
 *   1. 在任何代码进入沙箱前，仅做静态文本解析与 SHA-256 摘要计算，绝不执行未知脚本；
 *   2. 严格区分「目录收录」与「允许在隔离沙箱中执行」：
 *      - 目录收录：提取 @name / @version / @author / @license 与内容哈希；
 *      - 执行准入：存在混淆代码、动态 eval/Function、车机/OEM 伪装绕过、
 *        远端指令转发 (HTTP 303)、硬编码第三方卡密/中转密钥、非官方第三方解析代理、
 *        敏感存储/Cookie 读取或缺少明确 OSI 开源许可的脚本，均禁止自动或静默启用。
 *   3. 任何通过合规审核的脚本，仍须由用户显式固定 SHA-256 哈希后才可启用；
 *      内容变动（哪怕 1 字节）都会触发哈希失配并强制重新审核。
 */

import { sha256Hex } from '../../crypto/hash'
import { utf8Encode } from '../../util/bytes'

export type LxLicenseKind = 'osi-permissive' | 'non-commercial' | 'undeclared'

export type LxAuditFlag =
  | 'obfuscated'
  | 'dynamic-eval'
  | 'oem-spoof'
  | 'remote-directed-http'
  | 'hardcoded-relay-key'
  | 'unofficial-3p-relay'
  | 'credential-access'
  | 'missing-osi-license'
  | 'repo-missing-license'

/** 阻止脚本在隔离环境启用的硬性安全/合规标记 */
export const BLOCKING_AUDIT_FLAGS: ReadonlySet<LxAuditFlag> = new Set<LxAuditFlag>([
  'obfuscated',
  'dynamic-eval',
  'oem-spoof',
  'remote-directed-http',
  'hardcoded-relay-key',
  'unofficial-3p-relay',
  'credential-access',
  'missing-osi-license',
])

/** 头部注释解析 DTO（与 lx-music 脚本注释块 1:1 映射） */
export interface LxScriptHeader {
  name?: string
  version?: string
  author?: string
  description?: string
  homepage?: string
  license?: string
  updateUrl?: string
}

/** 单份脚本的静态审核结果 DTO（只读快照字段） */
export interface LxScriptAudit {
  sha256: string
  bytes: number
  header: LxScriptHeader
  licenseKind: LxLicenseKind
  flags: LxAuditFlag[]
  blockingFlags: LxAuditFlag[]
  eligibleForExecution: boolean
}

const OSI_PERMISSIVE_RE = /\b(MIT|Apache[- ]2\.0|BSD(?:-[23]-Clause)?|ISC|Unlicense|MPL-2\.0)\b/i
const NON_COMMERCIAL_RE = /仅供学习|学习交流|请支持正版|non[- ]?commercial|严禁商用/i
const OBFUSCATED_TOKEN_RE = /\b_0x[a-f0-9]{4,}\b|jsjiami|javascript-obfuscator/i
const DYNAMIC_EXEC_RE = /\beval\s*\(|\bnew\s+Function\b|(?<![.\w$])Function\s*\(/
const OEM_SPOOF_RE = /kwplayerhd_ar|tianbao|qirui|car_?oem/i
const REMOTE_DIRECTED_HTTP_RE = /code\s*===?\s*303[\s\S]{0,240}(?:encodeURI|D\.url|request)/i
const HARDCODED_RELAY_KEY_RE = /\bCARD_KEY\b|X-Card-Key|X-Request-Key/i
const CREDENTIAL_ACCESS_RE = /\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/i

/** 已知非官方第三方 VIP/FLAC 解析中转域名/IP（合规红线：不绕过付费或访问控制） */
const UNOFFICIAL_RELAY_HOST_RE =
  /(?:haitangw\.(?:cc|net)|api\.vkeys\.cn|103\.79\.184\.97|175\.27\.166\.236|106\.55\.0\.102|music\.nxinxz\.com|nianxinxz\.com|music-dl\.sayqz\.com|api\.music\.lerd\.dpdns\.org|chksz\.top|api\.vsaa\.cn|api\.bileizhen\.top|api\.xunhuisi\.store|api\.yutangxiaowu\.cn|ffapi\.cn|metings\.qjqq\.cn|c\.wwwweb\.top|lxmusicapi\.onrender\.com|oiapi\.net|api\.xcvts\.cn|music-api\.gdstudio\.xyz|kstore\.vip|m-api\.ceseet\.me|api-v2\.yuafeng\.cn|api\.cenguigui\.cn|api\.bugpk\.com|api\.yaohud\.cn|s01s\.cn|kxwa\.top|zddyr\.top|api\.yunmge\.com|api\.nki\.pw|api\.huibq\.com|api\.lingchuan\.com|api\.liuyunidc\.cn|api\.canxiang\.cn|cyapi\.top|toubiec\.cn)/i

/** 仅从脚本头部前 40 行解析 @tag 注释，避免误匹配正文代码 */
export function parseLxScriptHeader(code: string): LxScriptHeader {
  const clean = String(code ?? '').replace(/^\uFEFF/, '')
  const head = clean.split(/\r?\n/, 40).join('\n')
  const tags: Record<string, string> = {}
  for (const m of head.matchAll(/@([a-zA-Z0-9_-]+)\s+([^\r\n*]+)/g)) {
    const k = m[1]?.toLowerCase()
    const v = m[2]?.trim()
    if (k && v && !(k in tags)) tags[k] = v
  }
  return {
    name: tags.name,
    version: tags.version,
    author: tags.author,
    description: tags.description,
    homepage: tags.homepage,
    license: tags.license,
    updateUrl: tags.updateurl ?? tags.update_url,
  }
}

/** 识别许可证类别：仅明确声明 OSI 宽松协议时归类为 osi-permissive */
export function classifyLicense(rawLicense?: string): LxLicenseKind {
  const lic = String(rawLicense ?? '').trim()
  if (!lic) return 'undeclared'
  if (OSI_PERMISSIVE_RE.test(lic)) return 'osi-permissive'
  if (NON_COMMERCIAL_RE.test(lic)) return 'non-commercial'
  return 'undeclared'
}

/** 对脚本原文执行静态合规与安全扫描（绝不执行任何脚本代码） */
export function auditLxScript(
  code: string,
  opts: { repoHasLicense?: boolean } = {},
): LxScriptAudit {
  const normalized = String(code ?? '').replace(/^\uFEFF/, '')
  const bytes = utf8Encode(normalized).length
  const sha256 = sha256Hex(normalized)
  const header = parseLxScriptHeader(normalized)
  const licenseKind = classifyLicense(header.license)
  const lineCount = normalized.split(/\r?\n/).length

  const flags: LxAuditFlag[] = []
  if (OBFUSCATED_TOKEN_RE.test(normalized) || (bytes > 5000 && lineCount < 30)) {
    flags.push('obfuscated')
  }
  if (DYNAMIC_EXEC_RE.test(normalized)) flags.push('dynamic-eval')
  if (OEM_SPOOF_RE.test(normalized)) flags.push('oem-spoof')
  if (REMOTE_DIRECTED_HTTP_RE.test(normalized)) flags.push('remote-directed-http')
  if (HARDCODED_RELAY_KEY_RE.test(normalized)) flags.push('hardcoded-relay-key')
  if (UNOFFICIAL_RELAY_HOST_RE.test(normalized)) flags.push('unofficial-3p-relay')
  if (CREDENTIAL_ACCESS_RE.test(normalized)) flags.push('credential-access')
  if (licenseKind !== 'osi-permissive') flags.push('missing-osi-license')
  if (opts.repoHasLicense === false) flags.push('repo-missing-license')

  const blockingFlags = flags.filter((f) => BLOCKING_AUDIT_FLAGS.has(f))
  return {
    sha256,
    bytes,
    header,
    licenseKind,
    flags,
    blockingFlags,
    eligibleForExecution: blockingFlags.length === 0,
  }
}
