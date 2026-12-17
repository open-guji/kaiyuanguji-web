#!/usr/bin/env python3
"""12-17 COS 数据桶全球加速开关（数据站 522 排查，docs/数据站522-排查与对策.md）。
用法：cos_accelerate.py show | enable | disable（默认 show，只读）。
需要 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET，可选 COS_REGION（默认 ap-shanghai）。
enable/disable 调 PutBucketAccelerate，之后再 show 读回核对。不打印密钥。"""
import hashlib, hmac, os, sys, time, urllib.error, urllib.parse, urllib.request

mode = (sys.argv[1] if len(sys.argv) > 1 else 'show').lower()
sid, skey, bucket = os.environ['COS_SECRET_ID'], os.environ['COS_SECRET_KEY'], os.environ['COS_BUCKET']
region = os.environ.get('COS_REGION', 'ap-shanghai')
host = f'{bucket}.cos.{region}.myqcloud.com'


def sign(method, param):
    start = int(time.time()) - 60
    key_time = f'{start};{start + 900}'
    sign_key = hmac.new(skey.encode(), key_time.encode(), hashlib.sha1).hexdigest()
    http_string = f'{method.lower()}\n/\n{param}=\nhost={host}\n'
    sts = f'sha1\n{key_time}\n{hashlib.sha1(http_string.encode()).hexdigest()}\n'
    sig = hmac.new(sign_key.encode(), sts.encode(), hashlib.sha1).hexdigest()
    return (f'q-sign-algorithm=sha1&q-ak={sid}&q-sign-time={key_time}&q-key-time={key_time}'
            f'&q-header-list=host&q-url-param-list={param}&q-signature={sig}')


def call(method, body=None):
    req = urllib.request.Request(f'https://{host}/?accelerate', data=body, method=method,
                                 headers={'Host': host, 'Authorization': sign(method, 'accelerate'),
                                          **({'Content-Type': 'application/xml'} if body else {})})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def show():
    st, txt = call('GET')
    print('GET accelerate →', st, txt.strip()[:300])
    return txt


show()
if mode in ('enable', 'disable'):
    status = 'Enabled' if mode == 'enable' else 'Suspended'
    st, txt = call('PUT', f'<AccelerateConfiguration><Status>{status}</Status></AccelerateConfiguration>'.encode())
    print('PUT accelerate', status, '→', st, txt.strip()[:300])
    if st >= 300:
        sys.exit('✗ 改失败')
    if status not in show():
        sys.exit('✗ 读回的状态不符')
    print('✓ 已', mode)
