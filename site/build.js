// Builds the GitHub Pages site into _site/ from site/ plus the repo's own docs, so nothing is written twice:
// the FAQ, install commands and structured data come from docs/FAQ.md and llms.txt. No dependencies.
// Run: node site/build.js   (then open _site/index.html, or serve _site/)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '_site');
const SITE = process.env.SITE_URL || 'https://harshul1484.github.io/switcher/';
const REPO = 'https://github.com/Harshul1484/switcher';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts use CRLF, which the heading search below doesn't match

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Links in docs/FAQ.md are relative to docs/; on the site they point at the site or at GitHub.
function href(u) {
  if (/^https?:/.test(u)) return u;
  const p = u.replace(/^\.\.\//, '');
  if (p === 'llms.txt') return 'llms.txt';
  if (p.startsWith('README.md#')) return '#' + p.split('#')[1];
  return `${REPO}/blob/main/${p}`;
}
// Inline Markdown used in the docs: code, bold, italics, links.
function inline(md) {
  const codes = [];
  let s = esc(md).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => `<a href="${esc(href(u.replace(/&amp;/g, '&')))}">${t}</a>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
const plain = (md) => md.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*([^*]+)\*/g, '$1');
function section(md, heading) {
  const start = md.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`Missing "## ${heading}"`);
  const rest = md.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}
function table(md) {
  const rows = md.split('\n').filter((l) => l.startsWith('|')).map((l) => l.slice(1, -1).split(' | ').map((c) => c.trim()));
  const [head, , ...body] = rows;
  return `<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>` +
    body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
}
const block = (md, lang) => {
  const m = md.match(new RegExp('```' + lang + '\\n([\\s\\S]*?)```'));
  if (!m) throw new Error(`Missing a \`\`\`${lang} block`);
  return esc(m[1].trimEnd());
};

const faqMd = read('docs/FAQ.md');
const llms = read('llms.txt');
const notes = JSON.parse(read('release-notes.json'));

// FAQ: "**Question?**\nAnswer" paragraphs under "## Questions"
const qa = section(faqMd, 'Questions').trim().split(/\n\s*\n/).map((p) => {
  const m = p.match(/^\*\*(.+?)\*\*\n([\s\S]+)$/);
  if (!m) throw new Error(`FAQ entry not in "**Question?**\\nAnswer" form: ${p.slice(0, 60)}`);
  return { q: m[1], a: m[2].trim() };
});
const faqHtml = qa.map(({ q, a }) => `<details><summary>${inline(q)}</summary><div><p>${inline(a)}</p></div></details>`).join('\n    ');

const install = section(llms, 'Install (commands an agent can run)');
const linuxRows = install.split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.slice(1, -1).split(' | ').map((c) => c.trim()));
const linuxHtml = '<thead><tr><th>Distribution</th><th>Commands</th></tr></thead><tbody>' +
  linuxRows.map(([d, c]) => `<tr><td>${esc(d)}</td><td><code>${esc(c.replace(/^`|`$/g, ''))}</code></td></tr>`).join('') + '</tbody>';

const updated = notes[0]?.date || new Date().toISOString().slice(0, 10);
const jsonld = JSON.stringify([
  {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Switcher',
    description: 'Free, open-source desktop app that saves several Claude Code accounts, switches between them with one click, and shows each account\'s session and weekly usage.',
    applicationCategory: 'DeveloperApplication', operatingSystem: 'Windows, macOS, Linux', url: SITE,
    downloadUrl: `${REPO}/releases/latest`, codeRepository: REPO, license: 'https://opensource.org/licenses/MIT',
    image: `${SITE}assets/og.png`, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  },
  {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: qa.map(({ q, a }) => ({ '@type': 'Question', name: plain(q), acceptedAnswer: { '@type': 'Answer', text: plain(a) } })),
  },
]).replace(/</g, '\\u003c');

const fill = {
  SITE, UPDATED: updated, JSONLD: jsonld, FAQ: faqHtml,
  TROUBLE: table(section(faqMd, 'Install problems')), MESSAGES: table(section(faqMd, 'Messages and what to do')),
  INSTALL_WINDOWS: block(install, 'powershell'), INSTALL_MAC: block(install, 'sh'), INSTALL_LINUX: linuxHtml,
};
let html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in fill)) throw new Error(`Unknown placeholder ${m}`);
  return fill[k];
});

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.cpSync(path.join(__dirname, 'assets'), path.join(OUT, 'assets'), { recursive: true });
fs.cpSync(path.join(__dirname, 'redesign'), path.join(OUT, 'redesign'), { recursive: true }); // redesign preview at /redesign/
fs.copyFileSync(path.join(ROOT, 'docs/screenshots/switcher-dark.png'), path.join(OUT, 'assets/switcher-dark.png'));
fs.writeFileSync(path.join(OUT, 'llms.txt'), llms);
fs.writeFileSync(path.join(OUT, 'faq.md'), faqMd.replace(/\]\(\.\.\/README\.md#install\)/, `](${REPO}#install)`).replace(/\]\(\.\.\/llms\.txt\)/, `](${SITE}llms.txt)`));
fs.writeFileSync(path.join(OUT, 'llms-full.txt'), [llms.trim(), faqMd.trim(), read('README.md').trim()].join('\n\n---\n\n') + '\n');
fs.writeFileSync(path.join(OUT, 'robots.txt'), `# Every crawler, including AI assistants, is welcome.\nUser-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);
fs.writeFileSync(path.join(OUT, 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  ['', 'llms.txt', 'llms-full.txt', 'faq.md'].map((p) => `  <url><loc>${SITE}${p}</loc><lastmod>${updated}</lastmod></url>`).join('\n') + '\n</urlset>\n');
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log(`Built ${path.relative(ROOT, OUT)}/ for ${SITE}: ${qa.length} questions`);
