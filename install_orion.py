"""Safe one-time install into an existing GitHub Pages site, preserving the app logic."""
from pathlib import Path
import re

root = Path('.')
index = root / 'index.html'
app = root / 'app.js'
if not index.exists() or not app.exists():
    raise SystemExit('Missing index.html or app.js in repository root. No files modified.')
html = index.read_text(encoding='utf-8')
js = app.read_text(encoding='utf-8')
if '</body>' not in html.lower():
    raise SystemExit('No closing body tag. No files modified.')
# Apply to the existing current code rather than replacing its business logic.
if 'analytics-widget.js' not in html:
    html = re.sub(r'</body>', '<script src="analytics-widget.js?v=9.5"></script>\n</body>', html, count=1, flags=re.I)
# Only update release metadata in the About section; never alter the calculations.
if 'function about(){' not in js:
    raise SystemExit('About section not found in app.js. No files modified.')
a = js.index('function about(){')
b = js.find('function render(){', a)
if b < 0:
    raise SystemExit('Could not isolate About section. No files modified.')
section = js[a:b]
section = re.sub(r'Release\s+9\.3(?:\.2)?\s*[·-]\s*Nova\s*🌠', 'Release 9.5 · Órion 🌌', section)
section = re.sub(r'Versão\s+9\.3(?:\.0|\.2)?', 'Versão 9.5.0', section)
section = re.sub(r'Release atual\s*[·-]\s*9\.3(?:\.2)?', 'Release atual · 9.5', section)
# Insert current release notes when the existing release history is a static list.
if 'Release 9.5' not in section and 'Versão 9.5.0' not in section:
    raise SystemExit('Version label format not recognized. No files modified.')
# If the existing app uses interactive release notes, promote 9.5 to current
# and keep the old 9.3.2 notes under the expandable historical versions.
if 'const releases=[' in section and "version:'9.5'" not in section:
    notes = """{version:'9.5',notes:[
    ['Add','Contadores de visualizações totais e visitantes únicos com Google Analytics 4.'],
    ['Add','Atualização diária automática das estatísticas.'],
    ['Add','Consentimento para estatísticas de utilização.'],
    ['Improve','Contadores posicionados acima do Histórico de versões.'],
    ['Improve','Credenciais protegidas em GitHub Secrets.']
  ]},
  """
    section = section.replace('const releases=[', 'const releases=[\n  '+notes, 1)
# A static history remains intact; never delete older notes.
# Preserve old release history; the widget will appear immediately before it.
js = js[:a] + section + js[b:]
index.write_text(html, encoding='utf-8')
app.write_text(js, encoding='utf-8')
print('Installed analytics widget and updated About version to 9.5.0; salary logic untouched.')
