#!/usr/bin/env python3
"""รวม supabase/functions/<name>/index.ts + logic.ts เป็นไฟล์เดียว (สำหรับวางใน dashboard editor ของ Supabase)
ใช้: python3 scripts/bundle_fn.py account-sync > /tmp/account-sync.ts"""
import re, sys, pathlib
d = pathlib.Path(__file__).resolve().parent.parent / 'supabase/functions' / sys.argv[1]
idx = (d / 'index.ts').read_text()
logic = (d / 'logic.ts').read_text()
logic = re.sub(r'^export ', '', logic, flags=re.M)
idx = re.sub(r"import \{[^}]*\} from './logic\.ts'\n", '', idx, flags=re.S)
lines = idx.split('\n')
last_import = max(i for i, l in enumerate(lines) if l.startswith('import '))
print('\n'.join(lines[:last_import + 1] + ['', '// ───────── logic.ts (รวมไว้ในไฟล์เดียว) ─────────', logic] + lines[last_import + 1:]))
