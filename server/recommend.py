# -*- coding: utf-8 -*-
"""推荐接口 —— 挂在 lain42.top 官方服务上的路由。

设计（和 friends.py 同一套哲学）：
1. 身份即订阅：license_key 就是用户身份，鉴权复用 Sync._entitlement 同款校验。
2. 服务端做协同过滤：只有服务端看得到「所有会员听了什么」，才能给出
   「和你口味相似的人也喜欢」—— 单个客户端做不到。
3. 不侵入同步数据库：只读 sync_documents.payload，同步协议不用改。
4. 算法在 Node 侧（packages/recommender）：本模块只做鉴权 + 取数 + 转发。
   这样算法与桌面/移动端共享同一份内核，测试也都在 vitest 里。

部署：把本模块 install(app) 到 FastAPI；配置 RECOMMENDER_URL 指向
recommend-server（默认 http://127.0.0.1:23332）。
"""
import os
import time
from urllib import request, parse

from fastapi import Header, HTTPException, Request

RECOMMENDER_URL = os.environ.get("RECOMMENDER_URL", "http://127.0.0.1:23332").rstrip("/")
# 生产级 Node 服务器强制 Bearer 鉴权（缺令牌 fail-fast）。FastAPI 侧作为唯一
# 可信中转，把令牌放在环境变量里转发，绝不下发给客户端（最小攻击面）。
RECOMMEND_TOKEN = os.environ.get("RECOMMEND_TOKEN", "").strip()


def _entitlement(db, authorization):
    """与 friends.py / Sync 一致的会员鉴权（复制以保持模块独立可拆卸）。"""
    token = ""
    if authorization:
        parts = str(authorization).split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            token = parts[1].strip()
        elif len(parts) == 1:
            token = parts[0].strip()
    if not token or not (6 <= len(token) <= 64):
        raise HTTPException(401, "missing or malformed token")
    conn = db()
    try:
        row = conn.execute(
            "SELECT product, status, expires_at FROM entitlements WHERE license_key = ?",
            (token,),
        ).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(401, "token not found")
    if row["status"] != "active":
        raise HTTPException(403, "entitlement inactive")
    if not str(row["product"] or "").startswith("music_"):
        raise HTTPException(403, "not a music membership")
    from datetime import datetime, timedelta, timezone
    if row["expires_at"]:
        try:
            exp = datetime.fromisoformat(str(row["expires_at"]))
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone(timedelta(hours=8)))
            if exp <= datetime.now(timezone(timedelta(hours=8))):
                raise HTTPException(403, "membership expired")
        except ValueError:
            pass
    return token


def _all_sync_docs(db):
    """读全部会员的同步文档，作为推荐模型的训练数据。"""
    conn = db()
    try:
        rows = conn.execute(
            "SELECT license_key, payload FROM sync_documents"
        ).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        try:
            import json
            payload = json.loads(r["payload"]) if isinstance(r["payload"], str) else r["payload"]
        except Exception:
            payload = {}
        out.append({"license_key": r["license_key"], "payload": payload or {}})
    return out


def _call(path, method="GET", body=None):
    url = RECOMMENDER_URL + path
    data = None if body is None else __import__("json").dumps(body).encode()
    headers = {"Content-Type": "application/json"}
    if RECOMMEND_TOKEN:
        headers["Authorization"] = "Bearer " + RECOMMEND_TOKEN
    req = request.Request(
        url,
        data=data,
        method=method,
        headers=headers,
    )
    try:
        with request.urlopen(req, timeout=10) as resp:
            return __import__("json").loads(resp.read().decode())
    except Exception as e:
        raise HTTPException(502, f"recommender unavailable: {e}")


class Recommend:
    def __init__(self, db):
        self.db = db
        self._last_refresh = 0.0

    def install(self, app):
        @app.get("/api/recommend/daily")
        def daily(authorization: str | None = Header(None), limit: int = 20):
            key = _entitlement(self.db, authorization)
            self._maybe_refresh()
            q = parse.urlencode({"user": key, "limit": limit})
            return _call("/api/recommend/daily?" + q)

        @app.get("/api/recommend/similar")
        def similar(seed: str, authorization: str | None = Header(None), limit: int = 12):
            key = _entitlement(self.db, authorization)
            self._maybe_refresh()
            q = parse.urlencode({"seed": seed, "user": key, "limit": limit})
            return _call("/api/recommend/similar?" + q)

        @app.post("/api/recommend/refresh")
        async def refresh(request: Request, authorization: str | None = Header(None)):
            _entitlement(self.db, authorization)
            self._refresh()
            return {"ok": True}

    def _maybe_refresh(self):
        # 5 分钟同步一次数据；频繁同步的场景可由外部定时调 /refresh
        if time.time() - self._last_refresh < 300:
            return
        self._refresh()

    def _refresh(self):
        docs = _all_sync_docs(self.db)
        _call("/api/recommend/refresh", method="POST", body=docs)
        self._last_refresh = time.time()
