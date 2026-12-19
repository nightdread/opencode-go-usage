import json, sqlite3, sys, os
from pathlib import Path
db = Path(os.environ.get('XDG_DATA_HOME') or Path.home()/'.local/share')/'opencode/opencode.db'
query = """
SELECT json_extract(data,'$.model.providerID'),json_extract(data,'$.model.id'),
       json_extract(data,'$.tokens')
FROM session_message WHERE session_id=? AND type='assistant'
"""
def aggregate(rows):
    models = {}
    missing = 0
    for provider, model, raw in rows:
        t = json.loads(raw) if raw else {}
        cache = t.get('cache') or {}
        values = [t.get('input'), t.get('output'), t.get('reasoning',0), cache.get('read',0), cache.get('write',0)]
        if not model or not all(type(v) is int and v>=0 for v in values):
            missing += 1
            continue
        key = (provider,model)
        item = models.setdefault(key,dict(provider=provider,id=model,total=0))
        item['total'] += sum(values)
    return dict(total=sum(x['total'] for x in models.values()),missing=missing,
                models=sorted(models.values(),key=lambda x:-x['total']))
if __name__=='__main__':
    with sqlite3.connect(db.as_uri()+'?mode=ro', uri=True, timeout=1) as conn:
        print(json.dumps(aggregate(conn.execute(query,(sys.argv[1],)))))
