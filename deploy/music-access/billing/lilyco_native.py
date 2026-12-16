"""Native music clients keep their device/loopback protocol but use the Lilyco issuer."""
import base64
import hashlib
import hmac
import html
import json
import re
import secrets
import time
from contextlib import closing
from urllib.parse import urlencode

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse

ISSUER = 'https://moji.lilyco42.top/api/lilyco/authorize'
EXCHANGE = 'https://music.lilyco42.top/api/account/native'
FLOW = '__Host-lyco_native_'
OPAQUE = re.compile(r'[A-Za-z0-9_-]{43}')
HEADERS = {'Cache-Control':'no-store','Referrer-Policy':'same-origin',
           'Content-Security-Policy':"frame-ancestors 'none'; base-uri 'none'; form-action 'self' http://127.0.0.1:* http://localhost:*"}

def migrate(conn):
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS lilyco_music_profiles (
      id INTEGER PRIMARY KEY, subject TEXT NOT NULL UNIQUE, member INTEGER UNIQUE
    );
    CREATE TABLE IF NOT EXISTS lilyco_music_flows (
      state TEXT PRIMARY KEY, browser TEXT NOT NULL, verifier TEXT NOT NULL,
      context TEXT NOT NULL, expires INTEGER NOT NULL, subject TEXT, member INTEGER
    );
    CREATE INDEX IF NOT EXISTS lilyco_flow_exp ON lilyco_music_flows(expires);
    """)

def tag(value):
    return hashlib.sha256(value.encode()).hexdigest()

def begin(oauth, context):
    raw = json.dumps(context)
    if len(raw) > 2400:
        return oauth._error_page('授权请求过长')
    now = int(time.time())
    state, browser, verifier = (secrets.token_urlsafe(32) for _ in range(3))
    with closing(oauth.db()) as db, db:
        db.execute("DELETE FROM lilyco_music_flows WHERE expires<=?",(now,))
        db.execute("INSERT INTO lilyco_music_flows(state,browser,verifier,context,expires) VALUES(?,?,?,?,?)",
                   (state,tag(browser),verifier,raw,now+600))
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    url = ISSUER+'?'+urlencode(dict(client_id='music_native',state=state,code_challenge=challenge))
    out = RedirectResponse(url,303,headers=HEADERS)
    out.set_cookie(FLOW+state,browser,secure=True,httponly=True,samesite='lax',max_age=600,path='/')
    return out

def device(oauth, code):
    code = code.strip().upper()
    if not code:
        return oauth._page('使用 Lilyco 账号连接音乐',
            '<form method="get" action="/studio/api/oauth/device"><label for="c">设备码</label>'
            '<input id="c" name="code" required maxlength="8" autocomplete="one-time-code">'
            '<button>使用 Lilyco 账号登录</button></form>', '请填写自己手机上显示的 8 位设备码。')
    with closing(oauth.db()) as db:
        pending=db.execute("SELECT client_id FROM oauth_device WHERE user_code=? AND status='pending' AND expires_at>?",
                           (code,int(time.time()))).fetchone()
    if not pending or pending[0]!='lyco-music-mobile':
        return oauth._error_page('设备码无效或已过期，请在手机上重新发起登录。')
    return begin(oauth,dict(client_id=pending[0],device=code))

def flow(db, request, state):
    if not OPAQUE.fullmatch(state):
        return None
    browser = request.cookies.get(FLOW+state,'')
    if not OPAQUE.fullmatch(browser):
        return None
    return db.execute('SELECT * FROM lilyco_music_flows WHERE state=? AND browser=? AND expires>?',
                      (state,tag(browser),int(time.time()))).fetchone()

def redeem(code, verifier):
    r=httpx.post(EXCHANGE,json={'code':code,'code_verifier':verifier},timeout=9,
                 headers={'User-Agent':'Lyco-Music-Account/1.0'},follow_redirects=False)
    r.raise_for_status()
    data=r.json()
    subject, member=data['id'],data['member']
    if not re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',subject):
        raise ValueError()
    if member is not None and (not re.fullmatch('[1-9][0-9]{0,18}',member) or int(member)>=2**63):
        raise ValueError()
    return subject,int(member) if member else None

def label(db, subject, member):
    if member is None:
        return 'Lilyco · '+subject[:8]
    row=db.execute('SELECT username FROM users WHERE id=?',(member,)).fetchone()
    return row[0] if row else None

def info(oauth, payload):
    if payload.get('aud') not in ('lyco-music-mobile','lyco-music-desktop'):
        return JSONResponse({'error':'invalid_token'},401)
    with closing(oauth.db()) as db:
        row=db.execute('SELECT subject,member FROM lilyco_music_profiles WHERE id=?',(-payload['uid'],)).fetchone()
        if not row or not (name:=label(db,*row)):
            return JSONResponse({'error':'invalid_token'},401)
        ents=[dict(r) for r in db.execute("""SELECT product,status,expires_at FROM entitlements
              WHERE user_id=? AND product GLOB 'music_*' ORDER BY id""",(row['member'],))]
        return JSONResponse(dict(sub=row['subject'],preferred_username=name,
            account_id=abs(payload['uid']),founder=False,picture='',entitlements=ents),headers=HEADERS)

def install(app, oauth):
    def error():
        out=oauth._error_page('登录请求已失效或账号关联冲突，请回到 Lyco Music 重新发起登录。')
        out.headers.update(HEADERS)
        return out

    @app.get('/api/oauth/lilyco/callback')
    def callback(request: Request,state:str='',code:str=''):
        with closing(oauth.db()) as db:
            row=flow(db,request,state)
        if not row or row['subject'] or not OPAQUE.fullmatch(code):
            return error()
        try:
            subject,member=redeem(code,row['verifier'])
        except (httpx.HTTPError,ValueError,TypeError,KeyError):
            return error()
        with closing(oauth.db()) as db, db:
            name=label(db,subject,member)
            if not name or not db.execute("""UPDATE lilyco_music_flows SET subject=?,member=?,verifier=''
              WHERE state=? AND subject IS NULL AND expires>?""",(subject,member,state,int(time.time()))).rowcount:
                return error()
        ctx=json.loads(row['context'])
        prompt='仅在设备码与本人手机一致时继续。设备码 '+html.escape(ctx['device']) if 'device' in ctx else '仅在本人桌面客户端发起登录时继续。'
        body=('<div class="scope">'+prompt+'<br>允许客户端读取音乐资料与会员状态，并保持登录。</div>'
              '<form method="post" action="/studio/api/oauth/lilyco/confirm">'
              +oauth._hidden({'state':state})+
              '<button name="action" value="approve">确认授权</button>'
              '<button class="ghost" name="action" value="deny">取消</button></form>')
        out=oauth._page('连接 Lyco Music',body,'已登录 '+name)
        out.headers.update(HEADERS)
        return out

    @app.post('/api/oauth/lilyco/confirm')
    async def confirm(request:Request):
        if request.headers.get('origin')!='https://lain42.top':
            return error()
        data=await request.form()
        state=str(data.get('state',''))
        allow=data.get('action')=='approve'
        now=int(time.time())
        with closing(oauth.db()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row=flow(db,request,state)
            if not row or not row['subject']:
                return error()
            ctx=json.loads(row['context'])
            db.execute('DELETE FROM lilyco_music_flows WHERE state=?',(state,))
            device_code=ctx.get('device')
            if device_code and not db.execute("""SELECT 1 FROM oauth_device WHERE user_code=?
                AND client_id=? AND status='pending' AND expires_at>?""",(device_code,ctx['client_id'],now)).fetchone():
                return error()
            uid=None
            if allow:
                other=db.execute("""SELECT 1 FROM lilyco_music_profiles
                    WHERE (subject=? AND member IS NOT NULL AND member IS NOT ?) OR (subject<>? AND member=?)""",
                    (row['subject'],row['member'],row['subject'],row['member'])).fetchone()
                if other:
                    return error()
                # Negative OAuth IDs are isolated from the positive IDs of billing accounts.
                db.execute("""INSERT INTO lilyco_music_profiles(subject,member) VALUES(?,?)
                    ON CONFLICT(subject) DO UPDATE SET member=excluded.member""",(row['subject'],row['member']))
                uid=-db.execute('SELECT id FROM lilyco_music_profiles WHERE subject=?',(row['subject'],)).fetchone()[0]
            if device_code:
                db.execute('UPDATE oauth_device SET status=?,user_id=? WHERE user_code=?',
                           ('approved' if allow else 'denied',uid,device_code))
                out=oauth._page('已连接' if allow else '已取消','<p>现在可以返回 Lyco Music。</p>')
            else:
                result={'state':ctx['state']}
                if allow:
                    result['code']=secrets.token_urlsafe(32)
                    db.execute("""INSERT INTO oauth_codes(code,client_id,user_id,redirect_uri,scope,
                        code_challenge,code_challenge_method,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)""",
                        (result['code'],ctx['client_id'],uid,ctx['redirect_uri'],ctx['scope'],ctx['code_challenge'],'S256',now+60,now))
                else:
                    result['error']='access_denied'
                out=RedirectResponse(ctx['redirect_uri']+'?'+urlencode(result),303)
            oauth._audit(db,'lilyco_approved' if allow else 'lilyco_denied',ctx['client_id'],uid)
        out.headers.update(HEADERS)
        out.delete_cookie(FLOW+state,path='/',secure=True,httponly=True,samesite='lax')
        return out
