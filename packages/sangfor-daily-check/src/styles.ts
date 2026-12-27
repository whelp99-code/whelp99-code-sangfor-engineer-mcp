export const styles = `
@page { size:A4; margin:14mm }
:root { color-scheme:light; --paper:#fff; --ink:#172638; --muted:#475b70; --rule:#ccd5de;
  --critical:#a51e32; --warning:#845000; --wash:#edf3f8 }
@media screen and (prefers-color-scheme:dark) {
  :root { color-scheme:dark; --paper:#111820; --ink:#edf4fa; --muted:#b7c7d6; --rule:#405264;
    --critical:#ff9caa; --warning:#ffcc80; --wash:#203043 }
}
body { margin:0; background:var(--paper); color:var(--ink); font:16px/1.55 system-ui,sans-serif;
  font-variant-numeric:tabular-nums; word-break:keep-all; overflow-wrap:anywhere }
main { max-width:52rem; margin:auto; padding:clamp(1rem,4vw,3rem) }
h1,h2,h3 { line-height:1.3; break-after:avoid }
h1 { font-size:clamp(1.65rem,4vw,2.3rem); margin:0 }
h2 { font-size:1.6rem; margin:2.25rem 0 .75rem }
h3 { font-size:1.25rem; margin:1.5rem 0 .5rem }
p { margin:.25em 0 }
.summary { display:flex; flex-wrap:wrap; gap:.5em; padding:1em; background:var(--wash); margin-top:1em }
.summary b { margin-inline-start:auto }
.action { color:var(--critical) }
.attention,.unknown,.not_checked { color:var(--warning) }
ul { margin:0; padding:0; list-style:none }
li { padding:1em 0; border-bottom:1px solid var(--rule) }
li b { margin-right:.5em }
small,h1+p { color:var(--muted); font-size:.9em }
table { width:100%; border-collapse:collapse }
th,td { text-align:right; padding:.6em; border-bottom:1px solid var(--rule) }
th:first-child { text-align:left }
thead { background:var(--wash) }
@media screen and (max-width:32rem) {
  table { font-size:.875rem; table-layout:fixed }
  th,td { padding:.55em .15em }
  th:nth-child(2) { width:27% }
  td b { display:block }
}
@media print {
  body { font-size:9pt; line-height:1.4; orphans:2; widows:2 }
  main { padding:0; max-width:none }
  li,tr,.summary { break-inside:avoid }
  li { padding:.55em 0 }
  h1 { font-size:18pt }
  h2 { font-size:14pt; margin:1em 0 .35em }
  h3 { font-size:11pt }
}`;
