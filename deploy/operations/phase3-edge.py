"""Render a candidate from the phase 2 gateway. Fail on drift; never write the active site."""
from pathlib import Path
import sys

original, ops, oldweb, newweb = sys.argv[1:]
source = Path(original).read_text()
admin = Path(ops,'admin.caddy').read_text().strip()
delivery = Path(ops,'app-operations.caddy').read_text().rstrip()

def replace(old, new):
    global source
    if source.count(old)!=1:
        raise ValueError('Gateway does not match the previous revision')
    source = source.replace(old,new)

if not source.rstrip().endswith('# END elynear-ops') or source.count('# BEGIN elynear-ops')!=1:
    raise ValueError('Unknown admin site')
source = source.split('# BEGIN elynear-ops')[0] + admin + '\n'
replace('root * '+oldweb+'\n', 'root * '+newweb+'\n')
replace('\t\t@unknownApi path /v1 /v1/*', delivery+'\n\t\t@unknownApi path /v1 /v1/*')
replace('(courtyard|cabin|isles|tide)-(day|sunset|night)[.]webp$',
        '(courtyard|cabin|isles|tide|w-[a-f0-9]{12})-(day|sunset|night)[.]webp$')
replace('\t\t\thandle @themeImage {', '''			@themeAudio {
				method GET HEAD
				path_regexp themeAudio ^/v[0-9]{13}-[a-f0-9]{12}/(courtyard|cabin|isles|tide|w-[a-f0-9]{12})[.]mp3$
			}
			handle @themeAudio {
				file_server
			}
			handle @themeImage {''')
sys.stdout.write(source)
