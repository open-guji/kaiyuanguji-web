#!/usr/bin/env python3
"""web_inbox 的 charfix / fixstate / thread(tm) → 中心库 feedback / discuss_reply（只复制，不删旧行，幂等）。
用法：python3 ops/charfix-to-feedback.py            # 只打印计划
      python3 ops/charfix-to-feedback.py --apply    # 实写
令牌：GUJI_DATA_TOKEN_READ（读 web_inbox）、FEEDBACK_TOKEN（写）。tv（表态）不在这里，另迁 text_decision。
"""
import hashlib, json, os, re, sys, urllib.error, urllib.parse, urllib.request
BASE = os.environ.get("GUJI_DATA_URL", "https://data.open-guji.com")
RT, WT = os.environ["GUJI_DATA_TOKEN_READ"], os.environ["FEEDBACK_TOKEN"]
APPLY = "--apply" in sys.argv
STATE = {"open": "pending", "discussing": "in_progress", "confirmed": "resolved", "adopted": "resolved", "rejected": "wontfix"}

def call(method, path, tok, body=None):
    r = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json", "User-Agent": "guji-ops"})
    try: return json.load(urllib.request.urlopen(r, timeout=30))
    except urllib.error.HTTPError as e: sys.exit(f"HTTP {e.code} {method} {path}: {e.read().decode()[:300]}")

def inbox(kind):
    out, after = [], 0
    while True:
        d = call("GET", f"/v1/web/inbox?kind={kind}&limit=200&after={after}", RT)
        out += d["items"]
        if not d.get("hasMore"): return out
        after = d["next"]

def target_of(v):
    k = v["kind"]
    at = v.get("cell_id") if k == "char" else v.get("start") if k == "span" else (v.get("anchor") or {}).get("start", "")
    end = "" if k == "char" else v.get("end") if k == "span" else (v.get("anchor") or {}).get("end", "")
    return f"{k}~{at}~{end}~{v.get('sub','') if k=='span' else ''}", at

fix = inbox("charfix"); fs = inbox("fixstate"); th = inbox("thread")
state = {(r["value"]["book_id"], r["value"]["volume"], r["value"]["target"]): r["value"] for r in fs}
plan_fb, plan_dr = [], []
for r in fix:
    v = r["value"]; tgt, at = target_of(v); k = v["kind"]
    st = state.get((v["book_id"], v["volume"], tgt))
    if k == "char": c = f"改字：{v.get('old_char') or '□'} → {v.get('new_char') or '（图形）'}"
    elif k == "span": c = f"一段（{v.get('sub')}）：{v.get('old_text','')} → {v.get('new_text','')}"
    else: c = f"专名有误：{v.get('text','')}"
    note = v.get("basis") or v.get("note") or ""
    if note: c += "\n" + note
    ts = int(v.get("ts") or r["ts"])
    voter = str(v.get("voter", ""))
    rec = {"id": f"fb_{ts}_{hashlib.sha1(r['key'].encode()).hexdigest()[:8]}", "created_ms": ts, "type": "bug", "category": "typo",
           "subtype": "fix:" + k, "status": STATE.get(st["state"], "pending") if st else "pending", "content": c[:2000],
           "resource_id": v["book_id"], "cell": at, "visibility": "hidden",
           "member": voter if re.fullmatch(r"[A-Za-z0-9]{8}", voter) else "", "owner_hash": voter,
           "extra": json.dumps({"from": "web_inbox", "key": r["key"], "target": tgt, "state": st, "value": v}, ensure_ascii=False)}
    u = v.get("u", v.get("u_start"))
    if isinstance(u, int): rec["u"] = u
    if st: rec["resolved_ref"] = st.get("version", "")
    plan_fb.append(rec)
for r in th:
    v = r["value"]
    if r["key"].startswith("tm:"):
        plan_dr.append({"op": "add", "ref_kind": "span", "ref_id": v["target"], "book": v["book_id"], "vol": v["volume"], "name": (v.get("name") or "")[:20],
                        "cred_hash": hashlib.sha256(str(v.get("voter", "")).encode()).hexdigest()[:16] if v.get("team") or not re.fullmatch(r"[0-9a-f]{16,64}", str(v.get("voter", ""))) else str(v["voter"]), "text": v["text"][:500], "staff": bool(v.get("team")), "_ts": v["ts"], "_key": r["key"]})
print(f"feedback {len(plan_fb)} 行，discuss_reply {len(plan_dr)} 行；fixstate {len(fs)} 行并入状态（匹配到 {sum(1 for x in plan_fb if x['status'] != 'pending') if plan_fb else 0} 条）")
from collections import Counter
print(Counter(x["status"] for x in plan_fb), Counter(x["subtype"] for x in plan_fb))
if APPLY:
    for rec in plan_fb: call("POST", "/v1/web/feedback", WT, {"op": "put", "record": rec})
    print("feedback 已写", len(plan_fb))
    json.dump(plan_dr, open("/tmp/wi/plan_dr.json", "w"), ensure_ascii=False)
    have = {}
    for d in plan_dr:
        k = (d["ref_id"], d["text"])
        key = d["ref_id"]
        if key not in have:
            have[key] = {x["text"] for x in call("GET", "/v1/web/discuss-reply?ref_kind=span&ref_id=" + urllib.parse.quote(key), WT).get("items", [])}
        if d["text"] in have[key]: continue
        body = {k: v for k, v in d.items() if not k.startswith("_")}
        call("POST", "/v1/web/discuss-reply", WT, body)
    print("discuss_reply 已写（已有的跳过）")
