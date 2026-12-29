/* Viva — the question engine.
   Static detectors read the code and turn each real pattern into the question an
   interviewer would ask from that exact line. Deterministic: no model, no network. */
(function () {
  const Viva = (window.Viva = window.Viva || {});

  /* ── helpers ─────────────────────────────────────────────── */
  const SRC_RE = /\.(java|kt|kts|scala|py|js|jsx|ts|tsx|go|rb|rs|cs|php|c|h|cpp|hpp|swift)$/i;
  const isSrc = (p) => SRC_RE.test(p);
  const L = (file) => file.lines || file.text.split('\n');
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const trimLine = (s) => s.replace(/\s+$/, '');

  function snippet(file, lineIdx, before, after) {
    const lines = L(file);
    const start = Math.max(0, lineIdx - (before == null ? 1 : before));
    const end = Math.min(lines.length, lineIdx + (after == null ? 6 : after));
    return {
      startLine: start + 1,
      code: lines.slice(start, end).map(trimLine).join('\n'),
    };
  }

  function className(path, lines) {
    const m = /(?:class|interface|record)\s+([A-Z]\w+)/.exec(lines.join('\n'));
    if (m) return m[1];
    return path.split('/').pop().replace(/\.[^.]+$/, '');
  }

  function methodName(line) {
    const m = /(?:public|private|protected|static|final|synchronized|\s)+[\w<>\[\],.\s]+\s+(\w+)\s*\(/.exec(line);
    return m ? m[1] : null;
  }

  /* ── detectors ───────────────────────────────────────────── */
  /* Each detector returns raw matches; build() turns a match into a question. */

  const detectors = [
    {
      id: 'opening',
      category: 'design',
      weight: 3,
      only: 'any',
      run(ctx) {
        const readme = ctx.files.find((f) => /readme\.md$/i.test(f.path));
        if (!readme) return [];
        const lines = L(readme);
        const firstProse = lines.findIndex((l) => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('!') && !l.trim().startsWith('[') && !l.trim().startsWith('>'));
        const idx = firstProse >= 0 ? firstProse : 0;
        const s = snippet(readme, idx, 0, 8);
        return [{ file: readme, lineIdx: idx, code: s.code, startLine: s.startLine }];
      },
      build(m, ctx) {
        const name = ctx.meta.name || ctx.slug;
        const lang = ctx.meta.language ? `, ${ctx.meta.language}` : '';
        return {
          question: `Sixty seconds on ${name}: what does it actually do, where does the state live, and which part of it was genuinely hard to get right?`,
          hint: 'Start with the one thing it guarantees. Then the part you would not want to be asked about.',
          rubric: [
            { label: 'what the system does, in one clear sentence', patterns: ['it is', 'it does', 'service that', 'system that', 'application that', 'app that', 'allows', 'lets', 'handles', 'manages', 'tracks', 'transfers', 'stores', 'reads', 'processes'] },
            { label: 'where state lives (database, queue, cache, files)', patterns: ['database', 'postgres', 'mysql', 'sqlite', 'mongo', 'redis', 'kafka', 'queue', 'table', 'file', 'storage', 'state', 'memory'] },
            { label: 'the hardest part and why it is hard', patterns: ['hardest', 'hard part', 'difficult', 'tricky', 'the problem', 'the challenge', 'trickiest', 'most complex', 'risky', 'trade-off', 'tradeoff'] },
            { label: 'a concrete piece of evidence from the code', patterns: ['.java', '.py', '.js', '.ts', '.go', 'class', 'function', 'endpoint', 'method', 'module', 'service'] },
          ],
          strong: `A strong answer names the one invariant the system protects${lang ? '' : ''}, says where the durable state lives, and picks a specific hard part instead of "scaling".`,
        };
      },
    },

    {
      id: 'transactional',
      category: 'transactions',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/@Transactional\b/.test(lines[i])) continue;
            let j = i + 1;
            while (j < lines.length && j < i + 4 && !/\(/.test(lines[j])) j++;
            const sig = lines[j] || lines[i];
            const s = snippet(f, i, 1, 8);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { method: methodName(sig) || 'this method', cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build(m, ctx) {
        const { method, cls } = m.meta;
        return {
          question: `${cls}.${method} runs inside one transaction. The first write lands, then something later in the method throws. Walk me through what the database does, and what the caller gets back.`,
          hint: 'Name the rollback, then name the exception that does not trigger it.',
          rubric: [
            { label: 'both writes roll back together (one unit of work)', patterns: ['roll back', 'rollback', 'rolled back', 'atomic', 'all or nothing', 'single transaction', 'one transaction', 'same transaction', 'undo'] },
            { label: 'the connection and transaction are shared by both statements', patterns: ['same connection', 'one connection', 'connection', 'session', 'transactional context', 'bound to the thread', 'thread-bound', 'entitymanager'] },
            { label: 'checked exceptions do not roll back by default', patterns: ['checked', 'runtimeexception', 'rollbackfor', 'unchecked', 'runtime exception', 'only runtime', 'declared exception'] },
            { label: 'what the caller sees (error, no partial state, retry)', patterns: ['caller', 'exception propagates', 'propagates', 'error', '500', 'retry', 'no partial', 'nothing written', 'fails'] },
          ],
          strong: `Strong: "Both statements share one connection and one transaction, so the debit is rolled back with the credit. If the exception is checked and I catch it inside, Spring will not roll back unless I set rollbackFor — so the caller could get a success with half the work done."`,
        };
      },
    },

    {
      id: 'tx-self-invocation',
      category: 'transactions',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          const txMethods = [];
          for (let i = 0; i < lines.length; i++) {
            if (/@Transactional\b/.test(lines[i])) {
              for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
                const n = methodName(lines[j]);
                if (n) { txMethods.push(n); break; }
              }
            }
          }
          if (!txMethods.length) continue;
          for (let i = 0; i < lines.length; i++) {
            for (const name of txMethods) {
              const re = new RegExp('(^|[^.\\w])' + name + '\\s*\\(', '');
              if (!re.test(lines[i])) continue;
              if (methodName(lines[i]) === name) continue; // the declaration itself
              if (/\bnew\s+/.test(lines[i])) continue;
              const s = snippet(f, i, 1, 4);
              out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { method: name, cls: className(f.path, lines) } });
              i = lines.length;
              break;
            }
          }
        }
        return out;
      },
      build(m) {
        return {
          question: `${m.meta.cls} calls ${m.meta.method}() on itself, and ${m.meta.method} is annotated @Transactional. What does that call actually get, and why?`,
          hint: 'This is the question that separates people who use the annotation from people who know how it works.',
          rubric: [
            { label: 'Spring wraps the bean in a proxy; the annotation is applied at the proxy', patterns: ['proxy', 'proxied', 'aop', 'interceptor', 'bytecode', 'wrapped'] },
            { label: 'a self-call bypasses the proxy, so no new transaction', patterns: ['self', 'internal call', 'bypass', 'does not go through the proxy', 'no transaction', 'not intercepted', 'direct call'] },
            { label: 'the fix (separate bean, TransactionTemplate, self-injection)', patterns: ['separate bean', 'another bean', 'transactiontemplate', 'self-inject', 'self inject', 'extract', 'move it', 'aopcontext', 'refactor'] },
            { label: 'what breaks in production because of it', patterns: ['no rollback', 'partial', 'not atomic', 'half', 'inconsistent', 'silently'] },
          ],
          strong: `Strong: "The annotation only applies when the call comes through the proxy. Calling it on this means no proxy, so no transaction boundary — it runs in whatever transaction the caller has, or none. I would move it to another bean or use TransactionTemplate."`,
        };
      },
    },

    {
      id: 'retry',
      category: 'failure',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/(@Retryable|maxAttempts|max_retries|retryCount|backoff|RetryTemplate|tenacity|resilience4j|\.retry\(|retries\s*[:=])/i.test(lines[i])) continue;
            const s = snippet(f, i, 2, 7);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build(m) {
        return {
          question: `This code retries when the call fails. If the first attempt actually succeeded but the response was lost on the way back, what stops the second attempt from doing the work twice?`,
          hint: 'The interviewer is listening for idempotency, not for the retry count.',
          rubric: [
            { label: 'the failure mode: a lost response is indistinguishable from a failure', patterns: ['lost', 'timeout', 'no response', 'did not get', 'unknown', 'ambiguous', 'may have succeeded', 'might have succeeded', 'network'] },
            { label: 'an idempotency key or request id carried across attempts', patterns: ['idempotency', 'idempotent', 'request id', 'request-id', 'key', 'correlation', 'dedupe', 'dedup'] },
            { label: 'a uniqueness constraint or dedupe store that rejects the repeat', patterns: ['unique', 'constraint', 'primary key', 'dedupe', 'dedup', 'store', 'table', 'redis', 'seen before'] },
            { label: 'the retry policy itself (cap, backoff, jitter, give up)', patterns: ['backoff', 'jitter', 'cap', 'limit', 'max attempts', 'maxattempts', 'give up', 'dead letter', 'exponential'] },
          ],
          strong: `Strong: "A retry after a lost response is a duplicate request. I carry an idempotency key from the client, store it with a unique constraint, and the second attempt returns the first result instead of writing again. Retries are capped, with jitter."`,
        };
      },
    },

    {
      id: 'idempotency',
      category: 'failure',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/idempoten/i.test(lines[i])) continue;
            const s = snippet(f, i, 2, 6);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build() {
        return {
          question: `Where is the idempotency key stored, and what happens when the same key arrives twice with a different body?`,
          hint: 'Two parts: the storage that survives a restart, and the mismatch case nobody tests.',
          rubric: [
            { label: 'the key is persisted, not held in memory', patterns: ['database', 'table', 'unique', 'persist', 'stored', 'redis', 'durable', 'row'] },
            { label: 'the repeat returns the original result instead of redoing the work', patterns: ['return', 'same result', 'replay', 'cached response', 'original', 'first response', 'no-op', 'skip'] },
            { label: 'same key with a different payload is a conflict, not a replay', patterns: ['conflict', 'different payload', 'mismatch', 'reject', '409', 'hash', 'fingerprint', 'checksum'] },
            { label: 'the race between two simultaneous attempts', patterns: ['race', 'concurrent', 'unique constraint', 'lock', 'atomic', 'insert first', 'second one fails'] },
          ],
          strong: `Strong: "The key is a row with a unique constraint, written in the same transaction as the work. A repeat returns the stored response. Same key with a different body is a 409, because it is a client bug, not a retry. The unique constraint is what wins the race between two simultaneous attempts."`,
        };
      },
    },

    {
      id: 'messaging',
      category: 'consistency',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/(outbox|KafkaTemplate|@KafkaListener|kafka|rabbit|sqs|sns|publish\(|producer\.send|\.send\(topic)/i.test(lines[i])) continue;
            const s = snippet(f, i, 2, 6);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines), line: lines[i].trim() } });
            break;
          }
        }
        return out;
      },
      build() {
        return {
          question: `You write to the database and publish to the broker. Those two cannot be atomic. Which one can you lose, and what in this code stops it?`,
          hint: 'Dual-write is the trap. Say what your ordering guarantees and who compensates.',
          rubric: [
            { label: 'names the dual-write problem explicitly', patterns: ['dual write', 'two systems', 'not atomic', 'cannot be atomic', 'both', 'either the database or', 'commit then publish', 'publish then commit'] },
            { label: 'the outbox (or equivalent) written in the same transaction', patterns: ['outbox', 'same transaction', 'one transaction', 'written with the row', 'table', 'relay', 'poller'] },
            { label: 'delivery is at-least-once, so the consumer must dedupe', patterns: ['at least once', 'at-least-once', 'duplicate', 'dedupe', 'dedup', 'idempotent consumer', 'exactly once', 'consumer key'] },
            { label: 'what happens when the broker is down or the relay dies', patterns: ['broker down', 'retry', 'stays in the table', 'pending', 'relay', 'catch up', 'replay', 'eventual'] },
          ],
          strong: `Strong: "Committing and publishing are two systems, so a crash between them either loses the event or publishes one that was never committed. I write the event to an outbox row in the same transaction, and a relay publishes it at least once. The consumer dedupes on the event id, so a redelivery writes nothing."`,
        };
      },
    },

    {
      id: 'lock',
      category: 'concurrency',
      weight: 3,
      run(ctx) {
        const out = [];
        const re = /(synchronized|ReentrantLock|ReentrantReadWriteLock|\.lock\(\)|Atomic(Integer|Long|Reference|Boolean)|ConcurrentHashMap|volatile|Semaphore|sync\.Mutex|sync\.RWMutex|threading\.Lock|asyncio\.Lock|Lock\(\))/;
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!re.test(lines[i])) continue;
            const s = snippet(f, i, 2, 7);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines), line: lines[i].trim() } });
            break;
          }
        }
        return out;
      },
      build(m) {
        const isAtomic = /Atomic|volatile|ConcurrentHashMap/.test(m.meta.line);
        return {
          question: isAtomic
            ? `You are relying on ${/Atomic/.test(m.meta.line) ? 'an atomic type' : 'concurrent state'} here. Two requests hit this at the same moment. What exactly is guaranteed, and what is not?`
            : `Two requests reach this at the same moment. What does the lock protect, what happens to the second one, and what happens if the process dies while holding it?`,
          hint: 'Say what the critical section covers, then say what it costs you.',
          rubric: [
            { label: 'what is protected, named precisely', patterns: ['protect', 'critical section', 'only one', 'mutual exclusion', 'guard', 'invariant', 'the balance', 'the counter', 'state'] },
            { label: 'the second request waits, fails or is rejected (and which)', patterns: ['wait', 'blocks', 'queue', 'rejected', 'timeout', 'trylock', 'fails fast', 'serialised', 'serialized'] },
            { label: 'visibility and memory, or why the atomic type is enough', patterns: ['visibility', 'happens-before', 'memory', 'volatile', 'compare and set', 'cas', 'atomic', 'read-modify-write'] },
            { label: 'the cost: throughput, contention, deadlock ordering', patterns: ['throughput', 'contention', 'slow', 'deadlock', 'ordering', 'lock ordering', 'bottleneck', 'serial', 'scale'] },
          ],
          strong: `Strong: "The lock makes the read-modify-write on this balance atomic across threads, so two concurrent transfers cannot both see the old value. The second request waits. That serialises every transfer on this account, which is why the real fix is a database-level conditional update or a per-account lock, taken in a fixed order to avoid deadlock."`,
        };
      },
    },

    {
      id: 'swallow',
      category: 'errors',
      weight: 3,
      run(ctx) {
        const out = [];
        const openRe = /(catch\s*\(\s*(Exception|Throwable|RuntimeException|\w+\s+\w+)\s*\)|except\s+(Exception|BaseException|[\w.]+)\s*(as\s+\w+)?\s*:)/;
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!openRe.test(lines[i])) continue;
            const window = lines.slice(i, Math.min(lines.length, i + 8)).join('\n');
            const handles = /(throw |rethrow|log\.|logger\.|LOGGER\.|printStackTrace|console\.error|logging\.|log\.error|metrics|increment|raise )/i.test(window);
            if (handles) continue;
            const s = snippet(f, i, 2, 6);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build() {
        return {
          question: `This catch block swallows the failure. When it fires in production, what does the caller believe happened, and how would you ever find out?`,
          hint: 'The honest answer starts with "it reports success".',
          rubric: [
            { label: 'the caller is told it worked', patterns: ['success', 'believes', 'thinks', 'no error', 'returns ok', 'silently', 'looks fine', 'swallow'] },
            { label: 'the data consequence (lost write, inconsistent state)', patterns: ['lost', 'missing', 'inconsistent', 'corrupt', 'not written', 'partial', 'silent', 'data loss'] },
            { label: 'how you would detect it: log, metric, alert, dead-letter', patterns: ['log', 'metric', 'alert', 'monitor', 'trace', 'dead letter', 'count', 'dashboard', 'sentry'] },
            { label: 'what it should do instead: fail fast, rethrow, retry, compensate', patterns: ['rethrow', 'throw', 'fail fast', 'propagate', 'retry', 'compensate', 'bubble', 'surface'] },
          ],
          strong: `Strong: "The caller gets a success it did not earn, and the write is silently lost — the worst kind of bug, because nothing pages. It should rethrow or at least log with the correlation id and increment a failure metric, so the next one is visible before a customer finds it."`,
        };
      },
    },

    {
      id: 'timeout',
      category: 'failure',
      weight: 3,
      run(ctx) {
        const out = [];
        const clientRe = /(new RestTemplate\(\)|RestTemplate|WebClient|HttpClient|OkHttp|CloseableHttpClient|axios|fetch\(|requests\.(get|post|put|delete)|http\.Get\(|http\.Post\(|urlopen|FeignClient|\.get\(\)\s*\.retrieve)/;
        const timeoutRe = /(timeout|setConnectTimeout|setReadTimeout|setConnectionTimeout|AbortController|connectTimeout|readTimeout|Duration\.of)/i;
        for (const f of ctx.files) {
          const text = f.text;
          if (!clientRe.test(text)) continue;
          if (timeoutRe.test(text)) continue;
          const lines = L(f);
          const idx = lines.findIndex((l) => clientRe.test(l));
          if (idx < 0) continue;
          const s = snippet(f, idx, 2, 6);
          out.push({ file: f, lineIdx: idx, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
        }
        return out;
      },
      build() {
        return {
          question: `This outbound call has no timeout configured. The remote service stops responding but keeps the connection open. What happens to your service, minute by minute?`,
          hint: 'Threads, connections, then the queue behind them.',
          rubric: [
            { label: 'the caller blocks and threads or connections are held', patterns: ['block', 'thread', 'connection', 'pool', 'hang', 'stuck', 'held', 'wait'] },
            { label: 'the pool exhausts and healthy requests start failing', patterns: ['exhaust', 'run out', 'pool', 'queue', 'cascade', 'cascading', 'unavailable', 'all requests', 'spread'] },
            { label: 'the fix: explicit connect and read timeouts, and a budget', patterns: ['timeout', 'connect timeout', 'read timeout', 'deadline', 'budget', 'abortcontroller', 'cancel'] },
            { label: 'isolation: circuit breaker, bulkhead, bounded queue, fallback', patterns: ['circuit breaker', 'bulkhead', 'bounded', 'fallback', 'degrade', 'isolate', 'resilience', 'retry with'] },
          ],
          strong: `Strong: "No read timeout means the thread waits indefinitely. The pool fills, and every unrelated request queues behind a call that will never return — one slow dependency becomes a total outage. I set connect and read timeouts, bound the pool, and put a circuit breaker in front so failures are fast and local."`,
        };
      },
    },

    {
      id: 'n-plus-one',
      category: 'data',
      weight: 2,
      run(ctx) {
        const out = [];
        const dbRe = /(repository\.|repo\.|dao\.|jdbc\.|entityManager\.|\.findById\(|\.findAll\(|\.query\(|\.execute\(|\.save\(|prisma\.|sequelize\.|knex\.|db\.\w+\.(find|select|get|all))/;
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/(for\s*\(|forEach|for\s+\w+\s+in\b|\.map\()/.test(lines[i])) continue;
            const window = lines.slice(i, Math.min(lines.length, i + 9)).join('\n');
            if (!dbRe.test(window)) continue;
            const s = snippet(f, i, 1, 8);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build() {
        return {
          question: `This loop touches the database once per item. At a thousand rows, how many round trips is that, and what would you do instead?`,
          hint: 'Count the queries, then say how you would make it one.',
          rubric: [
            { label: 'N+1: one query plus one per row', patterns: ['n+1', 'n plus one', 'one per', 'per row', 'per item', 'thousand', '1000', 'each iteration', 'round trip'] },
            { label: 'the cost: latency, connection pressure, load', patterns: ['latency', 'slow', 'round trip', 'connection', 'load', 'pressure', 'timeout'] },
            { label: 'the fix: a join, a batch query, fetch join, or an IN clause', patterns: ['join', 'batch', 'fetch join', 'in clause', 'single query', 'one query', 'eager', 'prefetch', 'bulk'] },
            { label: 'the trade-off: memory, pagination, index', patterns: ['memory', 'paginate', 'pagination', 'index', 'large', 'chunk', 'trade'] },
          ],
          strong: `Strong: "That is one query plus N — a thousand round trips where one would do. I would fetch the whole set with a join or a single IN query, and paginate so the fix does not turn into a memory problem."`,
        };
      },
    },

    {
      id: 'sql-build',
      category: 'data',
      weight: 3,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          if (!isSrc(f.path)) continue;
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            const t = l.trim();
            if (t.startsWith('//') || t.startsWith('*') || t.startsWith('#')) continue;
            const hasSql = /(select|insert|update|delete)\s+.{0,40}(from|into|set|where)/i.test(l);
            const hasConcat = /(["']\s*\+\s*[A-Za-z_$])|(\+\s*["'][^"']*\s*(where|from|values|and|set|limit))/i.test(l)
              || /\$\{[^}]+\}/.test(l) || /%s/.test(l) || /\bf["'][^"']*(select|insert|update|delete)/i.test(l);
            if (!(hasSql && hasConcat)) continue;
            if (/prepareStatement|setString|setInt|parameterized|\?\s*,/i.test(l)) continue;
            const s = snippet(f, i, 1, 4);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
          }
        }
        return out;
      },
      build() {
        return {
          question: `This query is assembled by string concatenation. What can a caller do to it, and what is the fix?`,
          hint: 'One word the interviewer wants to hear, plus why it works.',
          rubric: [
            { label: 'SQL injection: the input changes the query, not just the value', patterns: ['injection', 'inject', 'changes the query', 'alter the query', 'drop table', 'or 1=1', 'union', 'malicious'] },
            { label: 'parameterised queries or prepared statements', patterns: ['parameterized', 'parameterised', 'prepared statement', 'bind', 'placeholder', '?', 'named parameter'] },
            { label: 'why that works: the value is never parsed as SQL', patterns: ['never parsed', 'treated as data', 'not interpreted', 'escaped', 'separate', 'data not code'] },
            { label: 'the second line of defence: validation, least privilege, escaping', patterns: ['validate', 'allowlist', 'least privilege', 'permissions', 'escape', 'orm', 'read only'] },
          ],
          strong: `Strong: "The caller can close my quote and rewrite the statement. Parameters fix it because the value is sent separately and never parsed as SQL. I would also restrict the database user to what the app actually needs."`,
        };
      },
    },

    {
      id: 'long-method',
      category: 'design',
      weight: 2,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          let i = 0;
          while (i < lines.length) {
            const l = lines[i];
            if (!/(public|private|protected|def |function |func |async )/.test(l) || !/\(/.test(l)) { i++; continue; }
            let depth = 0, started = false, end = i;
            for (let j = i; j < Math.min(lines.length, i + 260); j++) {
              for (const ch of lines[j]) {
                if (ch === '{') { depth++; started = true; }
                else if (ch === '}') depth--;
              }
              if (started && depth <= 0) { end = j; break; }
            }
            const len = end - i + 1;
            if (len > 55) {
              const s = snippet(f, i, 0, 12);
              out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { len, cls: className(f.path, lines), name: methodName(l) || 'this method' } });
              i = end + 1;
            } else i++;
          }
        }
        return out;
      },
      build(m) {
        return {
          question: `${m.meta.name} is ${m.meta.len} lines. Which responsibilities did you mix in there, and what would you pull out first?`,
          hint: 'Be specific about the seams, not about "clean code".',
          rubric: [
            { label: 'names the actual responsibilities in this method', patterns: ['validation', 'parsing', 'business', 'persistence', 'logging', 'mapping', 'authorisation', 'authorization', 'calculation', 'orchestration', 'error'] },
            { label: 'the first extraction and why it is first', patterns: ['extract', 'pull out', 'separate', 'move', 'first', 'method', 'class', 'service'] },
            { label: 'what it costs today: testability, review, hidden coupling', patterns: ['test', 'hard to test', 'review', 'coupling', 'reuse', 'risk', 'understand', 'change'] },
            { label: 'the trade-off of splitting (indirection, transaction boundaries)', patterns: ['indirection', 'transaction', 'boundary', 'over-engineering', 'over engineering', 'too many', 'small classes'] },
          ],
          strong: `Strong: "It mixes validation, the domain rule and the persistence mapping. I would extract the rule into a pure function first, because that is the part I want to unit-test without a database — and I would keep the transaction boundary where it is."`,
        };
      },
    },

    {
      id: 'todo',
      category: 'design',
      weight: 1,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/(TODO|FIXME|HACK|XXX)\b/.test(lines[i])) continue;
            const s = snippet(f, i, 1, 3);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { note: clip(lines[i].trim(), 110) } });
            break;
          }
        }
        return out;
      },
      build(m) {
        return {
          question: `You left this note in the code: “${m.meta.note}”. What was unfinished, and what happens if this ships as it is?`,
          hint: 'Owning a known gap is a strong answer. Pretending it is fine is not.',
          rubric: [
            { label: 'says what is actually missing or broken', patterns: ['missing', 'not done', 'unfinished', 'does not', 'only works', 'assumes', 'hardcoded', 'temporary'] },
            { label: 'the consequence if it ships', patterns: ['breaks', 'fails', 'wrong', 'lose', 'inconsistent', 'risk', 'edge case', 'if'] },
            { label: 'the fix and how you would know it is fixed', patterns: ['fix', 'replace', 'add', 'test', 'verify', 'check', 'monitor'] },
            { label: 'why it was left (time, unknown, dependency)', patterns: ['time', 'later', 'depends', 'unknown', 'blocked', 'priority', 'scope'] },
          ],
          strong: `Strong: "That path assumes the payload always has an id, which is true for our client and false for the retry worker. It would write a null owner. The fix is a validation at the boundary plus a test that feeds it a missing id."`,
        };
      },
    },

    {
      id: 'secret',
      category: 'security',
      weight: 2,
      run(ctx) {
        const out = [];
        const re = /(password|passwd|secret|api[_-]?key|apikey|token|credential)\s*[:=]\s*["'][^"']{6,}["']/i;
        const ok = /(process\.env|os\.environ|getenv|System\.getenv|\$\{|<[^>]+>|changeme|placeholder|example|dummy|test|xxx|\*\*\*|your[_-]?)/i;
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!re.test(lines[i])) continue;
            if (ok.test(lines[i])) continue;
            const s = snippet(f, i, 1, 1);
            out.push({ file: f, lineIdx: i, code: s.code.replace(/[:=]\s*["'][^"']{6,}["']/, ': "•••redacted•••"'), startLine: s.startLine, meta: { key: (re.exec(lines[i]) || [])[1] || 'credential' } });
            break;
          }
        }
        return out;
      },
      build(m) {
        return {
          question: `There is a hardcoded ${m.meta.key} in this file. Where should it live, and what would you do about the copy that is already in the history?`,
          hint: 'Configuration is the easy half. Rotation and history are the real answer.',
          rubric: [
            { label: 'it belongs in configuration or a secret store, not in code', patterns: ['environment', 'env', 'config', 'vault', 'secret manager', 'parameter store', 'settings', 'inject'] },
            { label: 'it is already compromised: rotate it', patterns: ['rotate', 'revoke', 'compromised', 'exposed', 'assume', 'new one', 'invalidate'] },
            { label: 'git history keeps it, so deleting the line is not enough', patterns: ['history', 'git log', 'commit', 'rewrite', 'filter-branch', 'bfg', 'still there', 'clone'] },
            { label: 'the guard: secret scanning, pre-commit hook, CI check', patterns: ['scan', 'pre-commit', 'hook', 'ci', 'gitleaks', 'trufflehog', 'check'] },
          ],
          strong: `Strong: "It goes in the environment or a secret manager, injected at deploy. The one in the repo is already leaked — git history keeps it — so I rotate the credential first, then clean the history. And I add secret scanning to CI so the next one never lands."`,
        };
      },
    },

    {
      id: 'cache',
      category: 'consistency',
      weight: 2,
      run(ctx) {
        const out = [];
        for (const f of ctx.files) {
          const lines = L(f);
          for (let i = 0; i < lines.length; i++) {
            if (!/(redis|@Cacheable|@CacheEvict|CacheManager|memcache|ehcache|\.cache\(|cache\.get|cache\.set)/i.test(lines[i])) continue;
            const s = snippet(f, i, 2, 6);
            out.push({ file: f, lineIdx: i, code: s.code, startLine: s.startLine, meta: { cls: className(f.path, lines) } });
            break;
          }
        }
        return out;
      },
      build() {
        return {
          question: `This value is cached. The database changes underneath it. What does a reader get, for how long, and how does the cache get corrected?`,
          hint: 'Staleness window, invalidation, and what happens when Redis is gone.',
          rubric: [
            { label: 'the staleness window and its bound (TTL)', patterns: ['ttl', 'expire', 'stale', 'seconds', 'minutes', 'window', 'eventually', 'until'] },
            { label: 'invalidation: write-through, evict on write, version key', patterns: ['invalidate', 'evict', 'write through', 'delete the key', 'version', 'publish', 'bust'] },
            { label: 'the race between the write and the cache update', patterns: ['race', 'concurrent', 'read old', 'repopulate', 'between', 'order'] },
            { label: 'what happens when the cache is empty or down', patterns: ['miss', 'fallback', 'database', 'down', 'unavailable', 'degrade', 'stampede', 'warm'] },
          ],
          strong: `Strong: "Readers can be up to the TTL behind, which is fine for this field and not for the balance. I evict on write inside the same flow, version the key so a stale write cannot win, and the read falls back to the database on a miss — with a single-flight lock so a cold cache does not stampede."`,
        };
      },
    },

    {
      id: 'tests',
      category: 'testing',
      weight: 3,
      only: 'any',
      run(ctx) {
        const testFiles = ctx.allPaths.filter((p) => Viva.analyze.TEST_PATH.test(p));
        const src = ctx.files.filter((f) => !Viva.analyze.TEST_PATH.test(f.path));
        if (!src.length) return [];
        if (testFiles.length === 0) {
          const target = src.find((f) => /(service|controller|handler|engine|processor|core)/i.test(f.path)) || src[0];
          const s = snippet(target, 0, 0, 10);
          return [{ file: target, lineIdx: 0, code: s.code, startLine: 1, meta: { none: true, target: target.path } }];
        }
        const tf = ctx.files.find((f) => Viva.analyze.TEST_PATH.test(f.path));
        if (!tf) return [];
        const lines = L(tf);
        const testLine = lines.findIndex((l) => /(@Test|it\(|test\(|def test_|func Test)/.test(l));
        const idx = testLine >= 0 ? testLine : 0;
        const s = snippet(tf, idx, 0, 8);
        return [{ file: tf, lineIdx: idx, code: s.code, startLine: s.startLine, meta: { none: false, count: testFiles.length, target: tf.path } }];
      },
      build(m, ctx) {
        if (m.meta.none) {
          return {
            question: `There is no test in this repo that exercises ${m.meta.target.split('/').pop()}. How do you know it works, and what is the first test you would write?`,
            hint: 'The honest answer is how you verified it by hand. Then the test you would add.',
            rubric: [
              { label: 'how it was actually verified (manual run, logs, a demo)', patterns: ['ran it', 'manual', 'by hand', 'curl', 'postman', 'log', 'demo', 'tried', 'checked'] },
              { label: 'what that misses: regressions, edge cases, the failure path', patterns: ['regression', 'edge case', 'failure', 'error path', 'later', 'someone changes', 'break', 'not covered'] },
              { label: 'the first test: the behaviour that must not break', patterns: ['first test', 'would test', 'unit test', 'integration', 'assert', 'happy path', 'contract', 'invariant'] },
              { label: 'how you would make it testable (seams, fakes, containers)', patterns: ['mock', 'fake', 'stub', 'container', 'testcontainers', 'inject', 'seam', 'interface'] },
            ],
            strong: `Strong: "I ran it by hand against a local database and watched the rows. That proves it once. The first test I would write is the failure path — the second write throws and nothing is committed — because that is the behaviour I cannot check by eye."`,
          };
        }
        return {
          question: `You have ${m.meta.count} test file${m.meta.count === 1 ? '' : 's'}. Name one failure in this system that your suite would not catch.`,
          hint: 'Naming a real hole in your own tests is the strongest possible answer here.',
          rubric: [
            { label: 'a specific untested failure, not "edge cases"', patterns: ['concurrent', 'race', 'timeout', 'crash', 'restart', 'network', 'partial', 'retry', 'duplicate', 'large', 'slow', 'deadlock', 'partition'] },
            { label: 'why the current tests miss it', patterns: ['mock', 'mocked', 'unit only', 'happy path', 'in memory', 'no database', 'does not exercise', 'assume'] },
            { label: 'the test that would catch it', patterns: ['integration', 'container', 'chaos', 'fault', 'inject', 'kill', 'end to end', 'load', 'concurrent test'] },
            { label: 'the cost of the gap', patterns: ['production', 'incident', 'silently', 'outage', 'data', 'lose', 'only found'] },
          ],
          strong: `Strong: "Nothing here runs two transfers at once, so a lost update passes every test I have. I would add an integration test with real Postgres and two concurrent requests against one balance."`,
        };
      },
    },
  ];

  /* ── build the question set ──────────────────────────────── */
  function buildQuestions(repo) {
    const ctx = {
      files: repo.files,
      allPaths: repo.files.map((f) => f.path),
      meta: repo.meta,
      slug: repo.slug,
      stats: repo.stats,
    };

    const found = [];
    for (const d of detectors) {
      const scoped = d.only === 'any'
        ? ctx
        : Object.assign({}, ctx, { files: ctx.files.filter((f) => isSrc(f.path) && !Viva.analyze.TEST_PATH.test(f.path)) });
      let matches = [];
      try { matches = d.run(scoped) || []; } catch (e) { matches = []; }
      for (const m of matches.slice(0, 2)) {
        try {
          const q = d.build(m, ctx);
          found.push({
            detector: d.id,
            category: d.category,
            weight: d.weight,
            file: m.file.path,
            line: m.startLine,
            code: m.code,
            question: q.question,
            hint: q.hint,
            rubric: q.rubric,
            strong: q.strong,
          });
        } catch (e) { /* a detector that cannot build its question is skipped */ }
      }
    }

    // Rank: weight first, then variety of category, at most 2 per category.
    const byCat = {};
    for (const f of found) (byCat[f.category] = byCat[f.category] || []).push(f);
    for (const c of Object.keys(byCat)) byCat[c].sort((a, b) => b.weight - a.weight);

    const opening = found.find((f) => f.detector === 'opening');
    const picked = [];
    if (opening) picked.push(opening);

    const cats = Object.keys(byCat).sort((a, b) => {
      const wa = Math.max(...byCat[a].map((x) => x.weight));
      const wb = Math.max(...byCat[b].map((x) => x.weight));
      return wb - wa;
    });

    let round = 0;
    while (picked.length < 8 && round < 4) {
      let added = false;
      for (const c of cats) {
        if (picked.length >= 8) break;
        const list = byCat[c].filter((x) => !picked.includes(x));
        if (!list.length) continue;
        const usedInCat = picked.filter((p) => p.category === c).length;
        if (usedInCat > round) continue;
        picked.push(list[0]);
        added = true;
      }
      if (!added) break;
      round++;
    }

    // Order: open with the design question, then hardest first.
    const rest = picked.filter((p) => p !== opening).sort((a, b) => b.weight - a.weight);
    const ordered = (opening ? [opening] : []).concat(rest);

    return { questions: ordered.slice(0, 8), found, ctx };
  }

  Viva.questions = { buildQuestions, detectors };
})();
