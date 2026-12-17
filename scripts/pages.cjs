// GitHub Pages에 올릴 복사본에만 버전 정보를 넣는다. 앱 자체는 원본 그대로 실행할 수 있다.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

function siteFiles(read = file => fs.readFileSync(path.join(__dirname, '..', file)), prepared = new Date()) {
  const version = JSON.parse(read('package.json')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('package.json의 앱 버전을 확인하세요.');
  const worker = read('service-worker.js').toString();
  // 캐시에 넣을 파일과 배포할 파일의 목록을 한 곳에서 관리한다.
  const assets = vm.runInNewContext(worker + '\nASSETS', { self: { addEventListener() {} } });
  const files = new Map();
  for (const url of assets) {
    if (!/^\.\/[\w./-]*$/.test(url) || url.includes('..')) throw Error('잘못된 캐시 경로 ' + url);
    const file = url.slice(2) || 'index.html';
    if (!files.has(file)) files.set(file, read(file));
  }
  const meta = '<meta name="application-version" content="" />';
  const html = files.get('index.html').toString();
  if (!html.includes(meta) || !worker.includes("const CACHE = 'teum-local';")) {
    throw Error('배포본에 앱 버전이나 캐시 이름을 넣을 수 없습니다.');
  }
  files.set('index.html', html.replace(meta, `<meta name="application-version" content="${version}" />`));
  // 시각이나 커밋 번호를 넣지 않아 문서 수정과 같은 내용의 재배포는 캐시를 유지한다.
  const hash = createHash('sha256').update(worker);
  for (const [name, data] of files) {
    hash.update('\0' + name + '\0' + createHash('sha256').update(data).digest('hex'));
  }
  const build = hash.digest('hex').slice(0, 16);
  const cache = 'teum-assets-' + build;
  // 열린 화면의 정보는 오프라인에서도 읽고, 최신 배포 정보는 서버에서만 확인한다.
  const updatedAt = prepared.toISOString();
  files.set('index.html', files.get('index.html').replace('</head>',
    `<meta name="application-build" content="${build}" />\n<meta name="application-updated" content="${updatedAt}" />\n</head>`));
  files.set('update.json', JSON.stringify({build, updatedAt}));
  files.set('service-worker.js', worker.replace("'teum-local'", "'" + cache + "'"));
  for (const file of ['vendor/Pretendard-LICENSE.txt', 'vendor/PoorStory-LICENSE.txt', 'vendor/HiMelody-LICENSE.txt', 'icons/logo-symbol.svg']) files.set(file, read(file));
  return files;
}

if (require.main === module) {
  const site = path.join(__dirname, '..', '_site');
  const files = siteFiles();
  fs.rmSync(site, { recursive: true, force: true });
  for (const [file, data] of files) {
    const dest = path.join(site, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
}
module.exports = siteFiles;
