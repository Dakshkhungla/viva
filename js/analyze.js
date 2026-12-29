/* Viva — repo ingestion.
   Public GitHub repos only, read through the GitHub API and raw.githubusercontent.com.
   Everything runs in the browser; nothing is uploaded anywhere. */
(function () {
  const Viva = (window.Viva = window.Viva || {});

  const CODE_EXT = ['java', 'kt', 'kts', 'scala', 'py', 'js', 'jsx', 'ts', 'tsx', 'go', 'rb', 'rs',
    'cs', 'php', 'c', 'h', 'cpp', 'hpp', 'swift', 'sql', 'sh', 'proto', 'gradle', 'xml'];
  const DOC_EXT = ['md', 'yml', 'yaml', 'toml', 'json', 'cfg', 'ini', 'properties'];
  const SKIP_PATH = /(^|\/)(node_modules|vendor|third_party|dist|build|target|out|bin|obj|\.git|\.idea|\.gradle|\.venv|venv|site-packages|coverage|__pycache__|\.next|\.nuxt|assets|static\/vendor|migrations\/archive)(\/|$)/i;
  const SKIP_FILE = /(\.min\.(js|css)$|\.map$|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|poetry\.lock$|Cargo\.lock$|go\.sum$|\.(png|jpe?g|gif|svg|ico|webp|pdf|zip|tar|gz|jar|war|class|so|dll|exe|woff2?|ttf|eot|mp4|mov|mp3|wav|csv|xlsx?|docx?|pptx?|ipynb|snap)$)/i;
  const TEST_PATH = /(^|\/)(test|tests|spec|__tests__|src\/test|src\/tests)(\/|$)|(_test\.\w+|Test\.(java|kt)|Tests\.(java|kt)|\.(test|spec)\.(js|jsx|ts|tsx))$/i;
  const HOT_PATH = /(service|controller|handler|repository|dao|domain|core|worker|consumer|producer|client|transfer|ledger|payment|account|auth|order|api|usecase|manager|engine|processor|listener|scheduler)/i;

  const MAX_FILES = 42;
  const MAX_FILE_BYTES = 140 * 1024;
  const MAX_TOTAL_BYTES = 3.4 * 1024 * 1024;

  function parseRepo(input) {
    if (!input) return null;
    let s = String(input).trim();
    s = s.replace(/^git@github\.com:/i, '').replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    s = s.replace(/^github\.com\//i, '');
    s = s.replace(/\.git$/i, '').replace(/\/+$/, '');
    // drop anything after /tree/branch or /blob/...
    s = s.split(/\/(tree|blob|issues|pulls)\//)[0];
    const parts = s.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const [owner, repo] = parts;
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    return { owner, repo, slug: `${owner}/${repo}` };
  }

  function ext(path) {
    const m = /\.([A-Za-z0-9]+)$/.exec(path);
    return m ? m[1].toLowerCase() : '';
  }

  function rank(path) {
    const e = ext(path);
    let score = 0;
    if (CODE_EXT.includes(e)) score += 10;
    else if (DOC_EXT.includes(e)) score += 3;
    else return -1;
    if (TEST_PATH.test(path)) score += 2;
    if (HOT_PATH.test(path)) score += 6;
    if (/readme\.md$/i.test(path)) score += 8;
    if (/(^|\/)(pom\.xml|build\.gradle(\.kts)?|package\.json|go\.mod|requirements\.txt|pyproject\.toml|Cargo\.toml|composer\.json)$/i.test(path)) score += 9;
    if (/(^|\/)(schema|migrations?|ddl)/i.test(path) && e === 'sql') score += 5;
    if (/^\./.test(path)) score -= 5;
    score -= Math.min(6, (path.split('/').length - 1));
    return score;
  }

  async function ghJson(url) {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
    if (res.status === 404) {
      const err = new Error('not_found');
      err.code = 'not_found';
      throw err;
    }
    if (res.status === 403 || res.status === 429) {
      const err = new Error('rate_limit');
      err.code = 'rate_limit';
      const reset = res.headers.get('x-ratelimit-reset');
      err.resetAt = reset ? new Date(Number(reset) * 1000) : null;
      throw err;
    }
    if (!res.ok) {
      const err = new Error('http_' + res.status);
      err.code = 'http';
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
      while (i < items.length) {
        const idx = i++;
        try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = null; }
      }
    });
    await Promise.all(workers);
    return out;
  }

  /**
   * Load a repo: metadata, a ranked set of source files, and a few facts about it.
   * onProgress({step, message, signal}) is called as work proceeds.
   */
  async function loadRepo(slug, onProgress) {
    const progress = onProgress || function () {};
    const parsed = typeof slug === 'string' ? parseRepo(slug) : slug;
    if (!parsed) {
      const e = new Error('bad_input');
      e.code = 'bad_input';
      throw e;
    }

    progress({ step: 'meta', message: `Fetching ${parsed.slug}` });
    const meta = await ghJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`);
    if (meta.private) {
      const e = new Error('private');
      e.code = 'private';
      throw e;
    }
    const branch = meta.default_branch || 'main';

    progress({ step: 'tree', message: 'Listing files' });
    let tree;
    try {
      tree = await ghJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    } catch (e) {
      if (e.code === 'not_found') {
        const m = await ghJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/main?recursive=1`);
        tree = m;
      } else throw e;
    }

    const blobs = (tree.tree || []).filter((n) => n.type === 'blob');
    const candidates = blobs
      .filter((n) => !SKIP_PATH.test(n.path) && !SKIP_FILE.test(n.path))
      .map((n) => ({ path: n.path, size: n.size || 0, score: rank(n.path) }))
      .filter((n) => n.score >= 0 && n.size > 0 && n.size <= MAX_FILE_BYTES)
      .sort((a, b) => b.score - a.score || a.path.length - b.path.length);

    const picked = [];
    let total = 0;
    for (const c of candidates) {
      if (picked.length >= MAX_FILES) break;
      if (total + c.size > MAX_TOTAL_BYTES) continue;
      picked.push(c);
      total += c.size;
    }

    progress({ step: 'files', message: `Reading ${picked.length} files` });

    let done = 0;
    const files = await mapLimit(picked, 6, async (c) => {
      const url = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(branch)}/${c.path.split('/').map(encodeURIComponent).join('/')}`;
      const res = await fetch(url);
      done += 1;
      if (done % 6 === 0 || done === picked.length) {
        progress({ step: 'files', message: `Reading ${done} of ${picked.length} files` });
      }
      if (!res.ok) return null;
      const text = await res.text();
      if (!text || text.length > MAX_FILE_BYTES * 2) return null;
      return { path: c.path, text, lines: text.split('\n') };
    });

    const readable = files.filter(Boolean);
    if (!readable.length) {
      const e = new Error('empty');
      e.code = 'empty';
      throw e;
    }

    const stats = {
      fileCount: readable.length,
      totalFiles: blobs.length,
      loc: readable.reduce((n, f) => n + f.lines.length, 0),
      testFiles: blobs.filter((n) => TEST_PATH.test(n.path)).length,
      languages: countLanguages(blobs),
    };

    return {
      slug: parsed.slug,
      owner: parsed.owner,
      repo: parsed.repo,
      branch,
      meta: {
        name: meta.name,
        fullName: meta.full_name,
        description: meta.description || '',
        language: meta.language || '',
        stars: meta.stargazers_count || 0,
        url: meta.html_url,
        topics: meta.topics || [],
        pushedAt: meta.pushed_at,
      },
      files: readable,
      stats,
    };
  }

  function countLanguages(blobs) {
    const map = {};
    for (const b of blobs) {
      const e = ext(b.path);
      if (!CODE_EXT.includes(e)) continue;
      map[e] = (map[e] || 0) + 1;
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 5);
  }

  Viva.analyze = { parseRepo, loadRepo, ext, TEST_PATH, CODE_EXT };
})();
