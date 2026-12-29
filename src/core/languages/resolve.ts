/* Turns an import specifier into a repository path. Only tracked paths are ever returned. */

export interface PathAlias {
  /** For example `@app/*`. */
  readonly pattern: string;
  /** Repository paths, for example `src/app/*`. */
  readonly targets: readonly string[];
}

export interface ImportRequest {
  readonly from: string;
  readonly language: string;
  readonly specifier: string;
  readonly names: readonly string[];
}

const MODULE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
const SOURCE_OF: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

/** The repository files an import points at. Empty for packages and unknown paths. */
export function resolveImport(
  request: ImportRequest,
  tracked: ReadonlySet<string>,
  aliases: readonly PathAlias[] = [],
): string[] {
  return request.language === 'python' ? resolvePython(request, tracked) : resolveScript(request, tracked, aliases);
}

function resolveScript(
  request: ImportRequest,
  tracked: ReadonlySet<string>,
  aliases: readonly PathAlias[],
): string[] {
  const { from, specifier } = request;
  if (specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')) {
    const base = normalize(`${directory(from)}/${specifier}`);
    const found = base === null ? null : findScript(base, tracked);
    return found === null ? [] : [found];
  }
  for (const alias of aliases) {
    const middle = matchAlias(alias.pattern, specifier);
    if (middle === null) continue;
    for (const target of alias.targets) {
      const base = normalize(target.replace('*', middle));
      const found = base === null ? null : findScript(base, tracked);
      if (found !== null) return [found];
    }
  }
  return [];
}

function findScript(base: string, tracked: ReadonlySet<string>): string | null {
  if (tracked.has(base)) return base;
  const extension = /\.[cm]?jsx?$/.exec(base)?.[0];
  if (extension !== undefined) {
    const stem = base.slice(0, -extension.length);
    for (const source of SOURCE_OF[extension] ?? []) {
      if (tracked.has(stem + source)) return stem + source;
    }
  }
  const prefix = base === '' ? '' : `${base}/`;
  for (const candidate of [
    ...MODULE_EXTENSIONS.map((ext) => base + ext),
    ...MODULE_EXTENSIONS.map((ext) => `${prefix}index${ext}`),
  ]) {
    if (tracked.has(candidate)) return candidate;
  }
  return null;
}

function resolvePython(request: ImportRequest, tracked: ReadonlySet<string>): string[] {
  const { from, specifier, names } = request;
  const dots = /^\.*/.exec(specifier)?.[0].length ?? 0;
  const rest = specifier.slice(dots).replaceAll('.', '/');

  let bases: string[];
  if (dots > 0) {
    const parts = directory(from).split('/').filter(Boolean);
    if (dots - 1 > parts.length) return [];
    bases = [[...parts.slice(0, parts.length - (dots - 1)), ...(rest === '' ? [] : [rest])].join('/')];
  } else {
    // Absolute imports start at the repository root or at a `src` folder.
    bases = [rest, `src/${rest}`];
  }

  for (const base of bases) {
    const prefix = base === '' ? '' : `${base}/`;
    const found = new Set<string>();
    // `from package import name` may name a submodule.
    let needsPackage = names.length === 0;
    for (const name of names) {
      const child = findPython(prefix + name, tracked);
      if (child === null) needsPackage = true;
      else found.add(child);
    }
    const module = findPython(base, tracked);
    if (needsPackage && module !== null) found.add(module);
    if (found.size > 0) return [...found];
  }
  return [];
}

function findPython(base: string, tracked: ReadonlySet<string>): string | null {
  const prefix = base === '' ? '' : `${base}/`;
  for (const candidate of [`${base}.py`, `${prefix}__init__.py`, `${base}.pyi`]) {
    if (tracked.has(candidate)) return candidate;
  }
  return null;
}

/** Reads `compilerOptions.paths` from a tsconfig file, which may hold comments. */
export function parseTsconfigAliases(text: string): PathAlias[] {
  let config: unknown;
  try {
    // Strings are matched first, so comment markers inside them stay.
    const json = text.replace(
      /("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\/|,(?=\s*[}\]])/g,
      (_all, quoted: string | undefined) => quoted ?? '',
    );
    config = JSON.parse(json);
  } catch {
    return [];
  }
  const options = (config as { compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null)?.compilerOptions;
  if (typeof options?.paths !== 'object' || options.paths === null) return [];
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : '.';

  return Object.entries(options.paths).flatMap(([pattern, targets]) => {
    if (!Array.isArray(targets)) return [];
    const resolved = targets
      .filter((target): target is string => typeof target === 'string')
      .map((target) => normalize(`${baseUrl}/${target}`))
      .filter((target): target is string => target !== null);
    return [{ pattern, targets: resolved }];
  });
}

function matchAlias(pattern: string, specifier: string): string | null {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === specifier ? '' : null;
  const before = pattern.slice(0, star);
  const after = pattern.slice(star + 1);
  return specifier.length >= before.length + after.length && specifier.startsWith(before) && specifier.endsWith(after)
    ? specifier.slice(before.length, specifier.length - after.length)
    : null;
}

function directory(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

/** Removes `.` and `..`. Null when the path leaves the repository. */
function normalize(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join('/');
}
