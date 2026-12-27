#!/usr/bin/env python3
"""Static quality checks for the portfolio (no dependencies).
Fails (exit 1) on: missing SEO basics, invalid JSON-LD, images without
alt/dimensions, duplicate ids, broken internal anchors or asset paths,
external links without rel=noopener, and non-HTTPS resources."""
import json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# When run from the artifact export folder, index.html sits two levels up.
candidates = [os.path.join(ROOT, "index.html"),
              os.path.join(ROOT, "..", "index.html")]
path = next((c for c in candidates if os.path.exists(c)), candidates[0])
base = os.path.dirname(os.path.abspath(path))
html = open(path, encoding="utf-8").read()
errors, warnings = [], []

def need(cond, msg):
    if not cond: errors.append(msg)

need(html.lstrip().lower().startswith("<!doctype html>"), "missing doctype")
need("<title>Ismail Elbery | Senior Backend Engineer | PHP &amp; Laravel</title>" in html, "unexpected <title>")
for tag in ['name="description"', 'name="author"', 'name="robots"',
            'rel="canonical" href="https://ismailelbery.github.io/"',
            'property="og:title"', 'property="og:image" content="https://',
            'name="twitter:card"', 'rel="manifest"']:
    need(tag in html, f"missing head tag: {tag}")

m = re.search(r'application/ld\+json">(.*?)</script>', html, re.S)
need(bool(m), "missing JSON-LD")
if m:
    try: json.loads(m.group(1))
    except Exception as e: errors.append(f"invalid JSON-LD: {e}")

ids = re.findall(r'\bid="([^"]+)"', html)
dupes = sorted({i for i in ids if ids.count(i) > 1})
need(not dupes, f"duplicate ids: {dupes}")
idset = set(ids)
# Hashes handled by JS routing even when no element carries the id.
routed = re.compile(r'^(expertise|opensource)(-|$)|^project-|^case-(massar|payment|meeting)(-sim)?$|^(stack|architecture|testing|practices|frontend|sakinah|transaction-guard|product-sakinah)$')
for href in sorted(set(re.findall(r'href="#([^"]+)"', html))):
    if href and href not in idset and not routed.match(href):
        errors.append(f"broken internal anchor: #{href}")

for img in re.findall(r"<img[^>]*>", html):
    need('alt="' in img, f"img without alt: {img[:80]}")
    need('width="' in img and 'height="' in img, f"img without dimensions: {img[:80]}")

for a in re.findall(r'<a [^>]*target="_blank"[^>]*>', html):
    need('rel="noopener' in a, f'target=_blank without rel=noopener: {a[:80]}')
need("http://" not in html.replace("http://www.w3.org/2000/svg", ""), "non-HTTPS resource URL found")

for ref in sorted(set(re.findall(r'(?:src|href)="(assets/[^"]+)"', html))):
    if not os.path.exists(os.path.join(base, ref)):
        errors.append(f"missing asset: {ref}")

for token in ["مهندس برمجيات خلفية أول"]:
    need(token not in html, f"rejected Arabic title present: {token}")
need("Ismail_Elbery_CV.pdf" in html, "CV filename missing")

if errors:
    print("QUALITY CHECK FAILED")
    for e in errors: print(" -", e)
    sys.exit(1)
print(f"Quality check passed ({len(ids)} ids, {len(html)//1024} KB HTML).")
