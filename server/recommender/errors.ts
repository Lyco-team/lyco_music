/**
 * 结构化错误类型（lyco_dev: 禁止含糊报错 / 禁止吞错）。
 * 每个错误带：稳定错误码 + 上下文 + 可操作修复提示 + HTTP 状态码。
 */
export type ErrorCode =
  | 'CONFIG_INVALID'
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'PAYLOAD_TOO_LARGE'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'INTERNAL'

export class RecommendError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly hint: string

  constructor(code: ErrorCode, message: string, hint: string, status: number) {
    super(message)
    this.name = 'RecommendError'
    this.code = code
    this.hint = hint
    this.status = status
  }

  /** 输出给客户端：不泄露堆栈，但给出修复提示 */
  toJSON(): { ok: false; error: { code: ErrorCode; message: string; hint: string } } {
    return {
      ok: false,
      error: { code: this.code, message: this.message, hint: this.hint },
    }
  }

  static badRequest(message: string, hint: string): RecommendError {
    return new RecommendError('BAD_REQUEST', message, hint, 400)
  }
  static unauthorized(hint: string): RecommendError {
    return new RecommendError('UNAUTHORIZED', '访问令牌不正确', hint, 401)
  }
  static payloadTooLarge(limitMb: number): RecommendError {
    return new RecommendError('PAYLOAD_TOO_LARGE', `请求体超过 ${limitMb}MB`, '分批提交同步文档', 413)
  }
  static notFound(path: string): RecommendError {
    return new RecommendError('NOT_FOUND', `未知端点：${path}`, '检查 /api/recommend/* 路径', 404)
  }
  static methodNotAllowed(): RecommendError {
    return new RecommendError('METHOD_NOT_ALLOWED', '方法不支持', '按 API 文档使用 GET/POST', 405)
  }
  static configInvalid(file: string, field: string, reason: string): RecommendError {
    return new RecommendError(
      'CONFIG_INVALID',
      `配置 ${file} 字段 ${field} 无效：${reason}`,
      '修正 TOML 配置后重启',
      500,
    )
  }
  static missingToken(envName: string): RecommendError {
    return new RecommendError(
      'CONFIG_INVALID',
      `缺少必需的环境变量 ${envName}`,
      `启动前设置 ${envName}=<强令牌>，或显式传入 opts.token 用于测试`,
      500,
    )
  }
  static internal(reason: string): RecommendError {
    return new RecommendError('INTERNAL', `服务内部错误：${reason}`, '查看服务端日志', 500)
  }
}
