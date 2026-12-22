import json, os, urllib.request
API = "https://pages-api.edgeone.ai/v1"; TOKEN = os.environ["EDGEONE_API_TOKEN"]
def call(action, **p):
    req = urllib.request.Request(API, data=json.dumps({"Action": action, **p}).encode(), method="POST", headers={"Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: d = json.load(r)
    except Exception as e:
        return {"error": str(e)[:200]}
    return (d.get("Data") or {}).get("Response") or d
r = call("DescribePagesProjects", PageNumber=1, PageSize=50)
for pr in r.get("Projects", []):
    if pr.get("Name") in ("kyg-staging", "kyg-ssr-spike"):
        safe = {k: v for k, v in pr.items() if k not in ("EnvVars", "EncryptedKVBindings")}
        print(json.dumps(safe, ensure_ascii=False)[:1500])
        pid = pr.get("ProjectId")
        for act in ("DescribePagesProjectCustomDomains", "DescribePagesCustomDomains", "DescribePagesDomains", "DescribeCustomDomains"):
            x = call(act, ProjectId=pid)
            print(act, json.dumps(x, ensure_ascii=False)[:800])
