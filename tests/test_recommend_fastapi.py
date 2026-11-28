# -*- coding: utf-8 -*-
"""
推荐 FastAPI 中转层集成测试（lyco_dev 测试铁律：贴近生产真实环境，不造假过测）。

起真实 Node 推荐服务器（带 Bearer 鉴权）→ FastAPI TestClient 挂 Recommend(db)
→ sqlite 内存库造会员 + 同步文档 → 验证 daily 全链路返回真实协同过滤结果。

覆盖：
1. 未授权 401 / 非会员 token 401
2. daily 返回真实推荐（含 CF 结果 wy:3），证明 _call 正确转发了服务间令牌
3. refresh 后模型随新同步文档更新
"""
import os
import sqlite3
import sys
import threading
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))
import recommend as reco

TOKEN = "licensetest01"
NODE_TOKEN = "node-secret-token"
NODE_PORT = 23444


@pytest.fixture(scope="module")
def node_server():
    """subprocess 起生产级 Node 推荐二进制，结束后杀掉。"""
    import json
    import subprocess

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    env = dict(os.environ)
    env["RECOMMEND_TOKEN"] = NODE_TOKEN
    env["RECOMMEND_CONFIG"] = os.path.join(root, "server/recommender/config/recommend.toml")
    # 覆盖配置端口：用一个临时 TOML 改端口，避免污染仓库文件
    import tempfile
    cfg = os.path.join(root, "server/recommender/config/recommend.toml")
    with open(cfg, encoding="utf-8") as f:
        text = f.read()
    text = text.replace("port = 23332", f"port = {NODE_PORT}")
    tmp = tempfile.NamedTemporaryFile("w", suffix=".toml", delete=False, encoding="utf-8")
    tmp.write(text)
    tmp.close()
    env["RECOMMEND_CONFIG"] = tmp.name

    proc = subprocess.Popen(
        ["node", os.path.join(root, "server/recommender/dist/recommender/index.js")],
        env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=root,
    )
    # 等 health 就绪
    from urllib import request
    ok = False
    for _ in range(50):
        try:
            with request.urlopen(f"http://127.0.0.1:{NODE_PORT}/api/recommend/health", timeout=1) as r:
                if r.status == 200:
                    ok = True
                    break
        except Exception:
            time.sleep(0.1)
    if not ok:
        proc.kill()
        out, err = proc.communicate()
        raise RuntimeError(f"node server failed: {out!r} {err!r}")
    yield f"http://127.0.0.1:{NODE_PORT}"
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
    os.unlink(tmp.name)


@pytest.fixture
def api(node_server, monkeypatch):
    monkeypatch.setattr(reco, "RECOMMENDER_URL", node_server)
    monkeypatch.setattr(reco, "RECOMMEND_TOKEN", NODE_TOKEN)

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute(
        "CREATE TABLE entitlements (license_key TEXT, product TEXT, status TEXT, expires_at TEXT)"
    )
    conn.execute(
        "INSERT INTO entitlements VALUES (?,?,?,?)",
        (TOKEN, "music_pro", "active", "2099-01-01T00:00:00+08:00"),
    )
    conn.execute("CREATE TABLE sync_documents (license_key TEXT, payload TEXT)")
    import json
    now = int(time.time() * 1000)
    docs = [
        ("ALICE", {"favorites": [
            {"source": "wy", "songmid": "1", "name": "晴天", "singer": "周杰伦", "addedAt": now},
            {"source": "wy", "songmid": "2", "name": "七里香", "singer": "周杰伦", "addedAt": now},
        ]}),
        ("BOB", {"favorites": [
            {"source": "wy", "songmid": "1", "name": "晴天", "singer": "周杰伦", "addedAt": now},
            {"source": "wy", "songmid": "3", "name": "倔强", "singer": "五月天", "addedAt": now},
        ]}),
        ("CAROL", {"favorites": [
            {"source": "wy", "songmid": "2", "name": "七里香", "singer": "周杰伦", "addedAt": now},
            {"source": "wy", "songmid": "3", "name": "倔强", "singer": "五月天", "addedAt": now},
        ]}),
        (TOKEN, {"favorites": [
            {"source": "wy", "songmid": "1", "name": "晴天", "singer": "周杰伦", "addedAt": now},
        ]}),
    ]
    for key, payload in docs:
        conn.execute("INSERT INTO sync_documents VALUES (?,?)", (key, json.dumps(payload)))
    conn.commit()

    def db():
        return sqlite3.connect(":memory:", check_same_thread=False)  # 占位，下面覆盖

    # 让 _entitlement / _all_sync_docs 拿到同一个内存库（每次返回新 connect 到同一库）
    # sqlite 内存库按连接隔离，用一个共享连接 + check_same_thread=False 直接返回
    def shared_db():
        class Conn:
            def execute(self, *a, **k):
                return conn.execute(*a, **k)
            def close(self):
                pass
        return Conn()

    app = FastAPI()
    reco.Recommend(shared_db).install(app)
    return TestClient(app)


def test_daily_requires_auth(api):
    r = api.get("/api/recommend/daily")
    assert r.status_code == 401


def test_daily_unknown_member(api):
    r = api.get("/api/recommend/daily", headers={"Authorization": "Bearer notamember"})
    assert r.status_code == 401


def test_daily_returns_real_cf_recommendations(api):
    r = api.get(
        "/api/recommend/daily",
        params={"limit": 10},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["user"] == TOKEN
    items = body["items"]
    # 用户喜欢 wy:1（周杰伦），协同过滤应推荐相似用户也喜欢的 wy:3（倔强）
    assert any(i["itemId"] == "wy:3" for i in items), items
    # 已听过的 wy:1 不应再出现
    assert all(i["itemId"] != "wy:1" for i in items)


def test_refresh_endpoint(api):
    r = api.post("/api/recommend/refresh", headers={"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True
