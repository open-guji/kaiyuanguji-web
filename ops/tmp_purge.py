import json, os
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client
c = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')
r = models.CreatePurgeTaskRequest(); r.ZoneId = os.environ['EDGEONE_DATA_ZONE_ID']; r.Type = 'purge_host'; r.Targets = ['staging.openguji.com']
try: print('purge_host:', c.CreatePurgeTask(r).to_json_string())
except Exception as e: print('ERR', str(e)[:300])
