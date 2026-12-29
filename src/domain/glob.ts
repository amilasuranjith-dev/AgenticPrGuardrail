/** Matches `**`, `*` and `?` without building a regular expression from policy text. */
export function matchesGlob(pattern: string, path: string): boolean {
  const patternParts = pattern.split('/');
  const pathParts = path.split('/');
  // reachable[j] means the pattern parts seen so far match the first j path parts.
  let reachable = pathParts.map(() => false);
  reachable.unshift(true);
  for (const part of patternParts) {
    const next = reachable.map(() => false);
    for (let j = 0; j <= pathParts.length; j += 1) {
      if (part === '**') next[j] = reachable[j] === true || (j > 0 && next[j - 1] === true);
      else if (j > 0) next[j] = reachable[j - 1] === true && matchesPart(part, pathParts[j - 1] as string);
    }
    reachable = next;
  }
  return reachable[pathParts.length] === true;
}

export function matchesAny(patterns: readonly string[] | undefined, path: string): boolean {
  return patterns?.some((pattern) => matchesGlob(pattern, path)) ?? false;
}

function matchesPart(pattern: string, value: string): boolean {
  let p = 0;
  let v = 0;
  let star = -1;
  let mark = 0;
  while (v < value.length) {
    if (pattern[p] === '*') {
      star = p++;
      mark = v;
    } else if (pattern[p] === '?' || pattern[p] === value[v]) {
      p += 1;
      v += 1;
    } else if (star !== -1) {
      p = star + 1;
      v = ++mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}
