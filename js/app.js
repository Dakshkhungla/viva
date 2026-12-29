/* Viva — the room: reading the repo, asking the questions, scoring the answers. */
(function () {
  const Viva = window.Viva;
  const $ = (id) => document.getElementById(id);

  const el = {
    views: { landing: $('view-landing'), loading: $('view-loading'), viva: $('view-viva'), report: $('view-report') },
    form: $('repo-form'),
    input: $('repo-input'),
    formError: $('form-error'),
    restart: $('restart-btn'),
    loadingRepo: $('loading-repo'),
    loadSteps: $('load-steps'),
    signals: $('signals'),
    loadingError: $('loading-error'),
    loadingBack: $('loading-back'),
    vivaRepo: $('viva-repo'),
    vivaProgress: $('viva-progress'),
    progressFill: $('progress-fill'),
    qCategory: $('q-category'),
    qAnchor: $('q-anchor'),
    qCode: $('q-code').querySelector('code'),
    qText: $('q-text'),
    qHint: $('q-hint'),
    micBtn: $('mic-btn'),
    micState: $('mic-state'),
    micTitle: $('mic-title'),
    micSub: $('mic-sub'),
    timer: $('timer'),
    wave: $('wave'),
    transcript: $('transcript'),
    scoreBtn: $('score-btn'),
    skipBtn: $('skip-btn'),
    speechNote: $('speech-note'),
    resultCard: $('result-card'),
    resultVerdict: $('result-verdict'),
    resultScore: $('result-score'),
    resultQuoteWrap: $('result-quote-wrap'),
    resultQuote: $('result-quote'),
    resultHit: $('result-hit'),
    resultMiss: $('result-miss'),
    resultStrong: $('result-strong'),
    nextBtn: $('next-btn'),
    reportRepo: $('report-repo'),
    reportTitle: $('report-title'),
    reportSub: $('report-sub'),
    reportGaps: $('report-gaps'),
    reportHeld: $('report-held'),
    reportThemes: $('report-themes'),
    reportFix: $('report-fix'),
    copyReport: $('copy-report'),
    retakeBtn: $('retake-btn'),
    newRepoBtn: $('new-repo-btn'),
    topNote: $('topbar-note'),
  };

  const state = {
    repo: null,
    questions: [],
    found: [],
    index: 0,
    results: [],
    report: null,
    scored: false,
  };

  /* ── views ─────────────────────────────────────────────── */
  function showView(name) {
    for (const key of Object.keys(el.views)) el.views[key].hidden = key !== name;
    el.restart.hidden = name === 'landing';
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  function setStep(step) {
    const order = ['meta', 'tree', 'files', 'analyze'];
    const current = order.indexOf(step);
    el.loadSteps.querySelectorAll('li').forEach((li) => {
      const i = order.indexOf(li.dataset.step);
      li.classList.toggle('active', i === current);
      li.classList.toggle('done', i < current);
    });
  }

  /* ── signals shown while reading ───────────────────────── */
  const SIGNAL_LABEL = {
    transactional: 'transaction boundaries',
    'tx-self-invocation': 'self-invoked transactions',
    retry: 'retry loops',
    idempotency: 'idempotency keys',
    messaging: 'broker writes',
    lock: 'locks and shared state',
    swallow: 'swallowed exceptions',
    timeout: 'unbounded outbound calls',
    'n-plus-one': 'queries inside loops',
    'sql-build': 'assembled SQL',
    'long-method': 'long methods',
    todo: 'unfinished notes',
    secret: 'hardcoded credentials',
    cache: 'cached values',
    tests: 'test coverage',
  };

  function renderSignals(found, stats) {
    const counts = {};
    for (const f of found) counts[f.detector] = (counts[f.detector] || 0) + 1;
    const chips = [];
    chips.push(`<span class="signal"><b>${stats.fileCount}</b> files read of ${stats.totalFiles}</span>`);
    chips.push(`<span class="signal"><b>${stats.loc.toLocaleString()}</b> lines</span>`);
    const order = ['transactional', 'messaging', 'retry', 'lock', 'swallow', 'timeout', 'sql-build', 'n-plus-one', 'cache', 'tests', 'secret', 'todo'];
    for (const key of order) {
      if (!counts[key]) continue;
      const label = SIGNAL_LABEL[key] || key;
      chips.push(`<span class="signal"><b>${counts[key]}</b> ${label}</span>`);
    }
    if (!stats.testFiles) chips.push('<span class="signal"><b>0</b> test files</span>');
    el.signals.innerHTML = chips.join('');
  }

  /* ── start ─────────────────────────────────────────────── */
  async function start(input) {
    el.formError.hidden = true;
    const parsed = Viva.analyze.parseRepo(input);
    if (!parsed) {
      el.formError.textContent = 'That does not look like a repo. Use github.com/owner/repo, or just owner/repo.';
      el.formError.hidden = false;
      return;
    }
    showView('loading');
    el.loadingRepo.textContent = parsed.slug;
    el.signals.innerHTML = '';
    el.loadingError.hidden = true;
    el.loadingBack.hidden = true;
    el.loadSteps.querySelectorAll('li').forEach((li) => li.classList.remove('active', 'done'));
    setStep('meta');

    try {
      const repo = await Viva.analyze.loadRepo(parsed, ({ step, message }) => {
        setStep(step);
        if (step === 'files') {
          const li = el.loadSteps.querySelector('[data-step="files"] .step-text');
          if (li) li.textContent = message;
        }
      });

      setStep('analyze');
      const built = Viva.questions.buildQuestions(repo);
      state.repo = repo;
      state.questions = built.questions;
      state.found = built.found;
      state.index = 0;
      state.results = [];

      renderSignals(built.found, repo.stats);
      await wait(500);

      if (!built.questions.length) {
        fail('Viva could not find enough structure in this repo to ask a fair question set. It needs at least a README or some source files with real logic — try a repo with a service layer or a database.');
        return;
      }

      el.vivaRepo.textContent = repo.slug;
      showView('viva');
      renderQuestion();
    } catch (e) {
      const msg = friendlyError(e);
      fail(msg);
    }
  }

  function friendlyError(e) {
    if (!e || !e.code) return 'Something went wrong reading that repo. Try again, or try another repo.';
    if (e.code === 'not_found' || e.code === 'private') return 'That repo is private or does not exist. Viva only reads public repositories.';
    if (e.code === 'rate_limit') {
      const when = e.resetAt ? e.resetAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'soon';
      return `GitHub's anonymous rate limit for this browser is used up (60 requests an hour). It resets around ${when}. Try again then, or try from another network.`;
    }
    if (e.code === 'empty') return 'There was no readable source in that repo.';
    if (e.code === 'bad_input') return 'That does not look like a GitHub repo.';
    return 'Could not read that repo: ' + (e.message || 'unknown error') + '. Try again, or try another repo.';
  }

  function fail(message) {
    el.loadingError.textContent = message;
    el.loadingError.hidden = false;
    el.loadingBack.hidden = false;
    el.loadSteps.querySelectorAll('li').forEach((li) => li.classList.remove('active'));
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ── the viva room ─────────────────────────────────────── */
  function renderQuestion() {
    const q = state.questions[state.index];
    if (!q) return finish();

    state.scored = false;
    el.qCategory.textContent = q.category;
    el.qAnchor.textContent = `${shortPath(q.file)}:${q.line}`;
    el.qCode.textContent = q.code;
    el.qText.textContent = q.question;
    el.qHint.textContent = q.hint || 'Answer the way you would in the room.';

    el.vivaProgress.textContent = `Question ${state.index + 1} of ${state.questions.length}`;
    el.progressFill.style.width = `${(state.index / state.questions.length) * 100}%`;

    el.transcript.value = '';
    el.resultCard.hidden = true;
    el.scoreBtn.disabled = false;
    el.scoreBtn.textContent = 'Score this answer';
    el.timer.textContent = '0:00';
    stopListening(true);
    setMicIdle();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function shortPath(p) {
    const parts = p.split('/');
    return parts.length <= 2 ? p : '…/' + parts.slice(-2).join('/');
  }

  /* ── speech ────────────────────────────────────────────── */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let listening = false;
  let baseText = '';
  let startedAt = 0;
  let timerId = null;
  let waveId = null;
  let speechBroken = false;

  function pickLang() {
    const l = (navigator.language || 'en-US');
    return /^en/i.test(l) ? l : 'en-US';
  }

  function speechSupported() {
    return !!SR && !speechBroken;
  }

  function setMicIdle() {
    el.micBtn.classList.remove('rec');
    el.micState.classList.remove('live');
    el.micState.textContent = 'not recording';
    el.micTitle.textContent = speechSupported() ? 'Speak your answer' : 'Type your answer';
    el.micSub.textContent = speechSupported()
      ? 'Tap the mic, then talk. You can edit the transcript before scoring.'
      : 'This browser has no speech recognition, so type it. Scoring works the same.';
    el.wave.classList.remove('on');
    el.wave.innerHTML = '';
  }

  function setMicLive() {
    el.micBtn.classList.add('rec');
    el.micState.classList.add('live');
    el.micState.textContent = 'recording';
    el.micTitle.textContent = 'Listening';
    el.micSub.textContent = 'Tap again to stop. Edit the transcript before you score it.';
    el.wave.classList.add('on');
    if (!el.wave.children.length) {
      for (let i = 0; i < 24; i++) el.wave.appendChild(document.createElement('i'));
    }
    if (waveId) clearInterval(waveId);
    waveId = setInterval(() => {
      for (const bar of el.wave.children) {
        bar.style.height = 3 + Math.random() * 22 + 'px';
      }
    }, 120);
  }

  function startTimer() {
    startedAt = Date.now();
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      el.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }, 500);
  }

  function stopTimer() {
    if (timerId) clearInterval(timerId);
    timerId = null;
  }

  function startListening() {
    if (!speechSupported()) {
      el.speechNote.hidden = false;
      el.speechNote.textContent = 'Speech recognition is not available in this browser, so type your answer. Everything else works the same.';
      el.transcript.focus();
      return;
    }
    baseText = el.transcript.value ? el.transcript.value.replace(/\s+$/, '') + ' ' : '';
    try {
      recognition = new SR();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = pickLang();
      recognition.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i];
          if (r.isFinal) finalText += r[0].transcript + ' ';
          else interim += r[0].transcript;
        }
        if (finalText) baseText += finalText;
        el.transcript.value = (baseText + interim).replace(/\s+/g, ' ').trimStart();
        el.transcript.scrollTop = el.transcript.scrollHeight;
      };
      recognition.onerror = (event) => {
        const err = event.error || '';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          speechBroken = true;
          stopListening(true);
          el.speechNote.hidden = false;
          el.speechNote.textContent = 'The microphone was blocked, so type your answer instead. Scoring is identical.';
        } else if (err === 'no-speech') {
          el.micState.textContent = 'no speech yet';
        } else if (err === 'network') {
          speechBroken = true;
          stopListening(true);
          el.speechNote.hidden = false;
          el.speechNote.textContent = 'Speech recognition needs a network this browser cannot reach. Type your answer instead.';
        }
      };
      recognition.onend = () => {
        if (listening) {
          try { recognition.start(); } catch (e) { /* it is already restarting */ }
        }
      };
      recognition.start();
      listening = true;
      setMicLive();
      startTimer();
      el.speechNote.hidden = true;
    } catch (e) {
      speechBroken = true;
      el.speechNote.hidden = false;
      el.speechNote.textContent = 'Speech recognition could not start here. Type your answer instead.';
    }
  }

  function stopListening(quiet) {
    listening = false;
    if (recognition) {
      try { recognition.stop(); } catch (e) { /* nothing to stop */ }
      recognition = null;
    }
    stopTimer();
    if (waveId) { clearInterval(waveId); waveId = null; }
    if (!quiet) setMicIdle();
  }

  el.micBtn.addEventListener('click', () => {
    if (listening) {
      stopListening();
    } else {
      startListening();
    }
  });

  /* ── scoring ───────────────────────────────────────────── */
  function score() {
    if (state.scored) return;
    const q = state.questions[state.index];
    if (!q) return;
    stopListening(true);
    setMicIdle();

    const answer = el.transcript.value.trim();
    const result = Viva.score.scoreAnswer(answer, q.rubric);
    state.results[state.index] = { question: q, answer, result };
    state.scored = true;

    renderResult(result);
    el.scoreBtn.disabled = true;
    el.scoreBtn.textContent = 'Scored';
    el.resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderResult(result) {
    el.resultCard.hidden = false;
    el.resultVerdict.textContent = result.verdict;
    el.resultVerdict.className = 'verdict ' + result.verdictClass;
    el.resultScore.textContent = `${result.points} of ${result.total} points`;

    if (result.quote) {
      el.resultQuoteWrap.hidden = false;
      el.resultQuote.textContent = '“' + result.quote + '”';
    } else {
      el.resultQuoteWrap.hidden = true;
    }

    el.resultHit.innerHTML = result.hit.length
      ? result.hit.map((h) => `<li>${escapeHtml(h)}</li>`).join('')
      : '<li class="empty">Nothing a strong answer would have said</li>';
    el.resultMiss.innerHTML = result.miss.length
      ? result.miss.map((m) => `<li>${escapeHtml(m)}</li>`).join('')
      : '<li class="empty">Nothing missing</li>';

    const notes = result.notes && result.notes.length ? result.notes.join(' ') : '';
    el.resultStrong.innerHTML = `<b>What a strong answer sounds like:</b> ${escapeHtml(state.questions[state.index].strong)}` +
      (notes ? `<br><br>${escapeHtml(notes)}` : '');

    el.nextBtn.textContent = state.index + 1 >= state.questions.length ? 'See the report' : 'Next question';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  el.scoreBtn.addEventListener('click', score);
  el.skipBtn.addEventListener('click', () => {
    const q = state.questions[state.index];
    if (!q) return;
    stopListening(true);
    setMicIdle();
    el.transcript.value = '';
    state.results[state.index] = { question: q, answer: '', result: Viva.score.scoreAnswer('', q.rubric) };
    state.scored = true;
    next();
  });
  el.nextBtn.addEventListener('click', next);
  el.transcript.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); score(); }
  });

  function next() {
    state.index += 1;
    if (state.index >= state.questions.length) {
      finish();
    } else {
      renderQuestion();
    }
  }

  /* ── report ────────────────────────────────────────────── */
  function finish() {
    const results = state.results.filter(Boolean);
    const report = Viva.score.buildReport(state.repo, state.questions, results);
    state.report = report;
    el.progressFill.style.width = '100%';

    el.reportRepo.textContent = report.repo;
    el.reportTitle.textContent = `You defended ${report.defended} of ${report.total}.`;
    const answeredNote = report.answered < report.total
      ? ` ${report.total - report.answered} question${report.total - report.answered === 1 ? ' was' : 's were'} left unanswered.`
      : '';
    el.reportSub.textContent =
      (report.defended === report.total
        ? 'Every question held up. Try a larger repo — or the same one with the interviewer turned up.'
        : 'The gaps below are the parts of your own system you could not explain under questioning. That is the list to fix before an interview finds it.') + answeredNote;

    el.reportGaps.innerHTML = report.gaps.length
      ? report.gaps.map((g) => `
        <div class="gap-item">
          <div class="gap-top">
            <span class="tag">${escapeHtml(g.question.category)}</span>
            <span class="q-anchor">${escapeHtml(shortPath(g.question.file))}:${g.question.line}</span>
            <span class="verdict ${g.result.verdictClass}">${escapeHtml(g.result.verdict)}</span>
          </div>
          <p class="gap-q">${escapeHtml(g.question.question)}</p>
          ${g.result.quote ? `<p class="gap-quote">“${escapeHtml(g.result.quote)}”</p>` : '<p class="gap-quote">No answer recorded.</p>'}
          <p class="gap-miss"><b>Never said:</b> ${escapeHtml(g.result.miss.join('; ') || 'nothing')}</p>
        </div>`).join('')
      : '<p class="gap-quote">Nothing went undefended. That is a good day.</p>';

    el.reportHeld.innerHTML = report.held.length
      ? report.held.map((h) => `
        <div class="held-item">
          <span class="held-check">✓</span>
          <div class="held-body">
            <p class="held-q">${escapeHtml(h.question.question)}</p>
            <p class="held-quote">${escapeHtml(h.result.quote || '')}</p>
          </div>
        </div>`).join('')
      : '<p class="gap-quote">Nothing yet.</p>';

    const themes = Object.entries(report.byTheme).sort((a, b) => b[1].total - a[1].total);
    el.reportThemes.innerHTML = themes.map(([name, t]) => {
      const pct = Math.round((t.hit / t.total) * 100);
      const colour = pct >= 100 ? 'var(--good)' : pct >= 50 ? 'var(--accent)' : 'var(--bad)';
      return `<div class="theme-row">
        <div class="theme-top"><span class="theme-name">${escapeHtml(name)}</span><span class="theme-count">${t.hit}/${t.total}</span></div>
        <div class="theme-track"><div class="theme-fill" style="width:${pct}%;background:${colour}"></div></div>
      </div>`;
    }).join('') || '<p>No themes yet.</p>';

    el.reportFix.textContent = report.fix;
    showView('report');
  }

  el.copyReport.addEventListener('click', async () => {
    const text = Viva.score.reportText(state.report, state.questions);
    try {
      await navigator.clipboard.writeText(text);
      el.copyReport.textContent = 'Copied';
      setTimeout(() => (el.copyReport.textContent = 'Copy this report'), 1800);
    } catch (e) {
      el.copyReport.textContent = 'Select and copy from the page';
      setTimeout(() => (el.copyReport.textContent = 'Copy this report'), 2400);
    }
  });

  el.retakeBtn.addEventListener('click', () => {
    state.index = 0;
    state.results = [];
    showView('viva');
    renderQuestion();
  });

  el.newRepoBtn.addEventListener('click', () => {
    showView('landing');
    el.input.value = '';
    el.input.focus();
  });

  el.restart.addEventListener('click', () => {
    stopListening(true);
    showView('landing');
    el.input.focus();
  });

  /* ── wiring ────────────────────────────────────────────── */
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    start(el.input.value);
  });

  document.querySelectorAll('.chip[data-repo]').forEach((chip) => {
    chip.addEventListener('click', () => {
      el.input.value = chip.dataset.repo;
      start(chip.dataset.repo);
    });
  });

  el.loadingBack.addEventListener('click', () => {
    showView('landing');
    el.input.focus();
  });

  // Deep link: ?repo=owner/name
  const params = new URLSearchParams(window.location.search);
  const deep = params.get('repo');
  if (deep) {
    el.input.value = deep;
    start(deep);
  } else {
    el.input.focus();
  }
})();
