"""Isolated end-to-end native authorization test. No external accounts or network."""
import secrets
import sqlite3
import tempfile
import uuid
from urllib.parse import urlparse,parse_qs

from fastapi import FastAPI
from fastapi.testclient import TestClient
import lilyco_native as native
import oauth_server as auth

def test_clients():
    temp=tempfile.TemporaryDirectory()
    def db():
        c=sqlite3.connect(temp.name+'/test.db')
        c.row_factory=sqlite3.Row
        return c
    c=db()
    c.executescript("""
    CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT);
    INSERT INTO users VALUES(21,'test-reader');
    CREATE TABLE entitlements(id INTEGER PRIMARY KEY,user_id INTEGER,product TEXT,status TEXT,expires_at TEXT);
    INSERT INTO entitlements VALUES(1,21,'music_year','active',null),(2,21,'unrelated','active',null);
    """)
    auth.migrate(c)
    c.close()
    app=FastAPI()
    tokens={}
    def sign(data):
        key=secrets.token_urlsafe()
        tokens[key]=data
        return key
    auth.OAuth(db,sign,tokens.get,None,secrets.token_urlsafe(),lambda:'now').install(app)
    host='https://lain42.top'
    client=TestClient(app,base_url=host,follow_redirects=False)
    base='/api/oauth/'
    user=str(uuid.uuid4())
    def query(r):
        assert r.status_code==303, r.status_code
        return dict((k,v[0]) for k,v in parse_qs(urlparse(r.headers['location']).query).items())
    def approve(start,decision='approve',member=21):
        q=query(start)
        assert q['client_id']=='music_native'
        state=q['state']
        code=secrets.token_urlsafe(32)
        params={'code':code,'state':state}
        def exchange(grant,verifier):
            assert grant==code and auth._pkce_s256(verifier)==q['code_challenge']
            return user,member
        native.redeem=exchange
        assert '确认授权' in client.get(base+'lilyco/callback',params=params).text
        form={'action':decision,'state':state}
        result=client.post(base+'lilyco/confirm',data=form,headers={'origin':host})
        assert '失效' in client.post(base+'lilyco/confirm',data=form,headers={'origin':host}).text
        return result
    def identity(grant):
        r=client.post(base+'token',data=grant)
        assert r.status_code==200
        assert client.post(base+'token',data=grant).status_code==400
        token=r.json()['access_token']
        assert tokens[token]['uid']<0
        return client.get(base+'userinfo',headers={'Authorization':'Bearer '+token}).json()
    mobile='lyco-music-mobile'
    def start():
        r=client.post(base+'device_authorization',data={'client_id':mobile}).json()
        return client.get(base+'device',params={'code':r['user_code']}),dict(client_id=mobile,device_code=r['device_code'],grant_type='urn:ietf:params:oauth:grant-type:device_code')
    page,grant=start()
    assert '已连接' in approve(page).text
    account=identity(grant)
    assert account['sub']==user and [x['product'] for x in account['entitlements']]==['music_year']
    page,grant=start()
    assert '已取消' in approve(page,'deny').text
    assert client.post(base+'token',data=grant).json()['error']=='access_denied'
    verifier=secrets.token_urlsafe(48)
    fields=dict(client_id='lyco-music-desktop',redirect_uri='http://127.0.0.1:23456/callback')
    start_desktop=client.get(base+'authorize',params={**fields,'response_type':'code','state':'original',
        'code_challenge':auth._pkce_s256(verifier),'code_challenge_method':'S256'})
    redirect=query(approve(start_desktop))
    assert redirect['state']=='original'
    assert account==identity(dict(**fields,grant_type='authorization_code',code=redirect['code'],code_verifier=verifier))
    user=str(uuid.uuid4())
    page,grant=start()
    assert '失效' in approve(page).text
    page,grant=start()
    assert '已连接' in approve(page,member=None).text
    free=identity(grant)
    assert free['sub']==user and not free['entitlements'] and free['account_id']!=account['account_id']
    temp.cleanup()
    print('Desktop and mobile, same identity, approval, cancellation, free profile, conflict checks passed')

if __name__=='__main__':
    test_clients()
