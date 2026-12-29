/* Viva — scoring.
   No model, no percentages out of thin air. Each question carries a rubric of the
   points a strong answer makes. The scorer checks which points the answer actually
   made, quotes the sentence where the answer went thin, and names what was missing. */
(function () {
  const Viva = (window.Viva = window.Viva || {});

  const HEDGES = [
    'basically', 'kind of', 'sort of', 'i think', 'i guess', 'probably', 'maybe',
    'should be fine', 'should work', 'it handles it', 'it just works', 'obviously',
    'not sure', 'i believe', 'more or less', 'something like that', 'and so on',
    'stuff like that', 'whatever', 'somehow', 'automatically',
  ];

  function normalise(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function words(text) {
    const t = normalise(text);
    if (!t) return [];
    return t.split(/[^a-z0-9+#.']+/).filter(Boolean);
  }

  function hits(text, patterns) {
    const t = normalise(text);
    const out = [];
    for (const p of patterns || []) {
      const needle = String(p).toLowerCase();
      if (!needle) continue;
      if (t.indexOf(needle) !== -1) out.push(p);
    }
    return out;
  }

  function sentences(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  function hedgeCount(sentence) {
    const s = normalise(sentence);
    let n = 0;
    for (const h of HEDGES) if (s.indexOf(h) !== -1) n++;
    return n;
  }

  /**
   * Score one answer against one rubric.
   * @returns {{points:number,total:number,coverage:number,verdict:string,verdictClass:string,
   *            quote:string,hit:string[],miss:string[],notes:string[],wordCount:number}}
   */
  function scoreAnswer(answer, rubric) {
    const rubricItems = rubric || [];
    const total = rubricItems.length || 1;
    const text = String(answer || '').trim();
    const wc = words(text).length;

    const hit = [];
    const miss = [];
    for (const item of rubricItems) {
      const matched = hits(text, item.patterns);
      if (matched.length) hit.push(item.label);
      else miss.push(item.label);
    }

    const points = hit.length;
    const coverage = total ? points / total : 0;

    let verdict = 'Not defended';
    let verdictClass = 'bad';

    if (!text || wc === 0) {
      verdict = 'No answer';
      verdictClass = 'bad';
    } else if (wc < 8) {
      verdict = 'Too thin to judge';
      verdictClass = 'bad';
    } else if (coverage >= 0.75 && wc >= 25) {
      verdict = 'Defended';
      verdictClass = 'good';
    } else if (coverage >= 0.5) {
      verdict = 'Partly defended';
      verdictClass = 'mid';
    } else if (coverage > 0) {
      verdict = 'Thin';
      verdictClass = 'mid';
    }

    // Where the answer went thin: the substantive sentence that carried the fewest points,
    // preferring one that also hedges.
    let quote = '';
    const sents = sentences(text).filter((s) => words(s).length >= 4);
    if (sents.length) {
      let worst = null;
      let worstScore = Infinity;
      for (const s of sents) {
        let sHits = 0;
        for (const item of rubricItems) if (hits(s, item.patterns).length) sHits++;
        const score = sHits * 2 - hedgeCount(s);
        if (score < worstScore) { worstScore = score; worst = s; }
      }
      quote = worst || sents[0];
      if (quote.length > 260) quote = quote.slice(0, 257).replace(/\s+\S*$/, '') + '…';
    }

    const notes = [];
    if (!text) {
      notes.push('Nothing was recorded, so there is nothing to defend here. In the room, saying "I do not know, but here is how I would find out" scores better than silence.');
    } else if (wc < 8) {
      notes.push('That is a fragment, not an answer. The interviewer cannot tell whether you know it or just recognised the word.');
    }
    const hedgesFound = HEDGES.filter((h) => normalise(text).indexOf(h) !== -1);
    if (hedgesFound.length && coverage < 0.75) {
      notes.push(`Filler that reads as uncertainty: ${hedgesFound.slice(0, 3).map((h) => `“${h}”`).join(', ')}.`);
    }
    if (coverage === 1 && wc >= 25) {
      notes.push('Every point a strong answer makes was in there.');
    }

    return { points, total, coverage, verdict, verdictClass, quote, hit, miss, notes, wordCount: wc };
  }

  /** Roll the per-question results into the report the person walks away with. */
  function buildReport(repo, questions, results) {
    const answered = results.filter((r) => r && r.result);
    const defended = answered.filter((r) => r.result.verdictClass === 'good');
    const total = questions.length;

    const byTheme = {};
    for (const r of answered) {
      const c = r.question.category;
      byTheme[c] = byTheme[c] || { hit: 0, total: 0, missed: [] };
      byTheme[c].total += 1;
      if (r.result.verdictClass === 'good') byTheme[c].hit += 1;
      else byTheme[c].missed.push(r);
    }

    const gaps = answered
      .filter((r) => r.result.verdictClass !== 'good')
      .sort((a, b) => (b.question.weight - a.question.weight) || (a.result.coverage - b.result.coverage));

    const held = defended;

    let fix = '';
    if (gaps.length) {
      const worst = gaps[0];
      const missing = worst.result.miss[0] || 'the core of the answer';
      fix = `The weakest spot is ${worst.question.category} (${worst.question.file.split('/').pop()}:${worst.question.line}). You answered without mentioning ${missing}. Rehearse that one out loud before your next interview — it is the question your own code will invite.`;
    } else if (answered.length) {
      fix = 'Nothing here went undefended. Point this at a bigger repo — the next one will find something.';
    } else {
      fix = 'No answers were scored, so there is nothing to fix yet.';
    }

    return {
      repo: repo.slug,
      defended: defended.length,
      answered: answered.length,
      total,
      byTheme,
      gaps,
      held,
      fix,
    };
  }

  function reportText(report, questions) {
    const lines = [];
    lines.push(`Viva — ${report.repo}`);
    lines.push(`Defended ${report.defended} of ${report.total} questions.`);
    lines.push('');
    if (report.gaps.length) {
      lines.push('Could not defend:');
      for (const g of report.gaps) {
        lines.push(`- [${g.question.category}] ${g.question.question}`);
        if (g.result.miss.length) lines.push(`  Never said: ${g.result.miss.join('; ')}`);
        if (g.result.quote) lines.push(`  Weak line: "${g.result.quote}"`);
      }
      lines.push('');
    }
    if (report.held.length) {
      lines.push('Held up:');
      for (const h of report.held) lines.push(`- [${h.question.category}] ${h.question.question}`);
      lines.push('');
    }
    lines.push(report.fix);
    return lines.join('\n');
  }

  Viva.score = { scoreAnswer, buildReport, reportText };
})();
