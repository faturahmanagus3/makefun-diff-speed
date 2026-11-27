// A faster drop-in for makefun-diff 1.0.0: run(input) returns make.fun's own patch of input { old, new },
// byte for byte the reference's, from an original implementation of the same rule:
//
//   Lines are cut after every "\n" (a "\r" stays part of its line; a last line without "\n" is a line too).
//   The common line prefix, then the common line suffix of what is left, are kept. Between them Myers's
//   greedy search runs from the first lines: on each diagonal it keeps the path reaching furthest into
//   the old text, a deletion wins a tie against an insertion, no move goes past either text's end, and
//   every run of equal lines is followed as far as it goes; the first path to reach both ends is the
//   script. The patch then groups the script's change runs into hunks with 3 kept lines of context.
//
// How this one is faster, without changing any answer: lines are interned to integer ids once; the
// search runs on flat Int32Arrays with no per-step allocation, keeping every level's furthest-reach
// row so the winning path can be read back off the rows with the same tie-break the forward pass
// used; and the search is confined to a band around the final diagonal. The band comes from a proven
// upper bound on the edit count (below): a state whose diagonal is further from the final diagonal
// than the edits left in the bound cannot lie on any script of that length, and every value inside
// the band is computed from in-band predecessors only, so banded values equal the full search's.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * A text's lines as integer ids: split after every "\n"; a line is its part plus whether it carries
 * the "\n" (all do but a text's last line, when the text does not end in one), and equal lines — same
 * code units, "\n" or its absence included — share one id. Two maps keep the two kinds apart without
 * building the "\n"-suffixed strings; `lines[id]` is the part and `bare[id]` marks the kind, which is
 * all the patch writer needs to write the line out again.
 */
function tokenizeIds(text, idsNL, idsTail, lines, bare) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const hasTail = parts[last] !== '';
  const out = new Int32Array(last + (hasTail ? 1 : 0));
  let w = 0;
  for (let i = 0; i < last; i++) {
    const part = parts[i];
    let id = idsNL.get(part);
    if (id === undefined) {
      id = lines.length;
      idsNL.set(part, id);
      lines.push(part);
      bare.push(0);
    }
    out[w++] = id;
  }
  if (hasTail) {
    const part = parts[last];
    let id = idsTail.get(part);
    if (id === undefined) {
      id = lines.length;
      idsTail.set(part, id);
      lines.push(part);
      bare.push(1);
    }
    out[w] = id;
  }
  return out;
}

/** The exact edit distance of a[a0..a1) into b[b0..b1), by a two-row longest-common-subsequence DP. */
function segmentDistance(a, a0, a1, b, b0, b1) {
  const la = a1 - a0;
  const lb = b1 - b0;
  let prev = new Int32Array(lb + 1);
  let cur = new Int32Array(lb + 1);
  for (let i = 1; i <= la; i++) {
    const av = a[a0 + i - 1];
    let left = 0;
    for (let j = 1; j <= lb; j++) {
      const v = av === b[b0 + j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], left);
      cur[j] = v;
      left = v;
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return la + lb - 2 * prev[lb];
}

/**
 * An upper bound on the edit distance of a into b, hence on the search's depth: lines that occur
 * exactly once in each text are anchors; a longest chain of anchors in order is kept, and each stretch
 * between two kept anchors is costed exactly (small stretches, by DP) or at its delete-all/insert-all
 * price (large ones). Keeping the chain and paying each stretch's price is a real edit script, so the
 * total bounds the true distance — and if it ever did not, the search below notices and starts over
 * unbanded, so a bound can only cost time, never correctness.
 */
function editBound(a, b, idSpace) {
  const n = a.length;
  const m = b.length;
  const freqA = new Int32Array(idSpace);
  const freqB = new Int32Array(idSpace);
  const posB = new Int32Array(idSpace);
  for (let j = 0; j < m; j++) {
    freqB[b[j]]++;
    posB[b[j]] = j;
  }
  for (let i = 0; i < n; i++) freqA[a[i]]++;
  const ai = [];
  const aj = [];
  for (let i = 0; i < n; i++) {
    const id = a[i];
    if (freqA[id] === 1 && freqB[id] === 1) {
      ai.push(i);
      aj.push(posB[id]);
    }
  }
  // A longest strictly increasing chain of the anchors' b-positions, in a-order (patience sorting).
  const count = aj.length;
  const tails = [];
  const tailAt = [];
  const before = new Int32Array(count).fill(-1);
  for (let t = 0; t < count; t++) {
    const v = aj[t];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) before[t] = tailAt[lo - 1];
    if (lo === tails.length) {
      tails.push(v);
      tailAt.push(t);
    } else {
      tails[lo] = v;
      tailAt[lo] = t;
    }
  }
  const chain = [];
  for (let t = tailAt.length === 0 ? -1 : tailAt[tailAt.length - 1]; t !== -1; t = before[t]) chain.push(t);
  chain.reverse();

  let total = 0;
  let pa = 0;
  let pb = 0;
  for (const t of chain) {
    total += stretchPrice(a, pa, ai[t], b, pb, aj[t]);
    pa = ai[t] + 1;
    pb = aj[t] + 1;
  }
  total += stretchPrice(a, pa, n, b, pb, m);
  return total;
}

/** One stretch's price for the bound: exact when small, delete-all/insert-all when large. */
function stretchPrice(a, a0, a1, b, b0, b1) {
  const la = a1 - a0;
  const lb = b1 - b0;
  if (la === 0) return lb;
  if (lb === 0) return la;
  if ((la + 1) * (lb + 1) <= 65536) return segmentDistance(a, a0, a1, b, b0, b1);
  return la + lb;
}

/**
 * The greedy search over the middles a and b (views, lengths n and m), confined to diagonals within
 * `reach` of the final diagonal K = n - m, where reach shrinks as the level grows: at level d only
 * |k - K| <= dub - d is explored, dub the bound. Returns { rows, found } — every level's furthest-
 * reach row and the depth at which both ends were reached — or null when the band closed first.
 */
function search(a, b, n, m, dub, x0) {
  const K = n - m;
  const rows = [new Int32Array([x0])];
  for (let d = 1; d <= n + m; d++) {
    const prev = rows[d - 1];
    const cur = new Int32Array(2 * d + 1);
    let lo = Math.max(-d, K - (dub - d));
    const hi = Math.min(d, K + (dub - d));
    if (lo > hi) return null;
    if ((lo - d) % 2 !== 0) lo++;
    // j = k + d walks the row's slots; the deletion's path is prev[j - 2], the insertion's prev[j].
    const jEnd = hi + d;
    for (let j = lo + d; j <= jEnd; j += 2) {
      const k = j - d;
      let delX = -1;
      let canDel = false;
      if (j >= 2) {
        delX = prev[j - 2];
        canDel = delX >= 0 && delX < n;
      }
      let insX = -1;
      let canIns = false;
      if (j <= 2 * d - 2) {
        insX = prev[j];
        canIns = insX >= 0 && insX - (k + 1) < m;
      }
      if (!canDel && !canIns) {
        cur[j] = -1;
        continue;
      }
      // Furthest into the old text wins; on a tie (delX + 1 === insX) the deletion's path is kept.
      let x = canDel && (!canIns || delX + 1 >= insX) ? delX + 1 : insX;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      cur[j] = x;
      if (x >= n && y >= m) {
        rows.push(cur);
        return { rows, found: d };
      }
    }
    rows.push(cur);
  }
  return null;
}

/**
 * The edit runs of a[a0..a1) into b[b0..b1) as [kind, count] pairs in order, by the header's greedy
 * search. The winning path is read back off the search's rows: from the ends of both middles, each
 * level's step is the one the forward pass took (the same comparison on the stored rows), preceded
 * by the run of equal lines that followed it.
 */
function editRuns(a, a0, a1, b, b0, b1, idSpace) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return m === 0 ? [] : [[INSERT, m]];
  if (m === 0) return [[DELETE, n]];
  const A = a.subarray(a0, a1);
  const B = b.subarray(b0, b1);

  // Level 0: no edits, the run of equal lines from the first lines.
  let x0 = 0;
  while (x0 < n && x0 < m && A[x0] === B[x0]) x0++;
  if (x0 >= n && x0 >= m) return x0 > 0 ? [[KEEP, x0]] : [];

  let result = search(A, B, n, m, editBound(A, B, idSpace), x0);
  if (result === null) result = search(A, B, n, m, Number.POSITIVE_INFINITY, x0);
  if (result === null) throw new Error('makefun-diff: the search ended without reaching both ends');
  const { rows, found } = result;

  const rev = [];
  const emit = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  let x = n;
  let k = n - m;
  for (let d = found; d >= 1; d--) {
    const prev = rows[d - 1];
    let delX = -1;
    let canDel = false;
    if (k > -d) {
      delX = prev[k + d - 2];
      canDel = delX >= 0 && delX < n;
    }
    let insX = -1;
    let canIns = false;
    if (k < d) {
      insX = prev[k + d];
      canIns = insX >= 0 && insX - (k + 1) < m;
    }
    const byDeletion = canDel && (!canIns || delX + 1 >= insX);
    const preX = byDeletion ? delX + 1 : insX;
    emit(KEEP, x - preX);
    emit(byDeletion ? DELETE : INSERT, 1);
    x = byDeletion ? delX : insX;
    k = byDeletion ? k - 1 : k + 1;
  }
  emit(KEEP, x);
  rev.reverse();
  return rev;
}

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** A line as the patch writes it: its op and the line, plus a "%" line when it ends its text bare. */
function written(op, part, bare) {
  return bare === 1 ? `${op}${part}\n%\n` : `${op}${part}\n`;
}

/** make.fun's patch of the two texts (the rule in this file's header), from their interned lines. */
function buildPatch(a, b, lines, bare) {
  const n = a.length;
  const m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  pushRun(KEEP, prefix);
  for (const r of editRuns(a, prefix, n - suffix, b, prefix, m - suffix, lines.length)) pushRun(r[0], r[1]);
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line
  // o and new line p; consecutive stretches that touch merge into one.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', lines[a[at]], bare[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', lines[a[c.o + i]], bare[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', lines[b[c.p + i]], bare[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', lines[a[at]], bare[a[at]]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input: its patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const idsNL = new Map();
  const idsTail = new Map();
  const lines = [];
  const bare = [];
  const a = tokenizeIds(input.old, idsNL, idsTail, lines, bare);
  const b = tokenizeIds(input.new, idsNL, idsTail, lines, bare);
  return buildPatch(a, b, lines, bare);
}
