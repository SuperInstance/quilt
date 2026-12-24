/**
 * Random expressions for the differential test: only what formulas can use,
 * over the names that expression.test.ts puts in scope.
 */

export type Random = () => number;

/** A small repeatable random source (mulberry32). */
export function randomFrom(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generate(random: Random, depth = 4): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  let fresh = 0;

  const REGEX = ['/l+/g', '/(o)(r)?/', '/[a-m]/gi', '/\\s*,\\s*/', '/^H|d$/g', '/(?<w>W\\w)/', '/\\d{1,2}/g', '/(?=l)/g', '/.$/s'];
  const NUMBERS = ['0', '1', '2', '-1', '3.5', '1e3', '0x1f', '10', '.5', 'NaN', 'Infinity'];
  const TEXTS = ["''", "'a'", '"Hello"', "'1'", "'l'", "' x, y '", "'\\n'", '`t`', "'$1-$&'"];

  /** @param vars - the arrow parameters in reach */
  function any(d: number, vars: string[]): string {
    if (d <= 0) return leaf(d, vars);
    return pick([number, number, text, text, list, bool, object, choice, member, leaf, odd])(d, vars);
  }
  function leaf(_d: number, vars: string[]): string {
    return pick([...vars, ...vars, 'a', 'b', 's', 'n', 'u', 't', 'o', 'xs', 'ws', 'o.x', 'o.y.z', 'caller.row',
      'caller.identity.tags', 'cells["a.b"]', 'cells.xs', pick(NUMBERS), pick(TEXTS), 'true', 'null', '[]', '{}'].map(wrapObject));
  }
  function odd(d: number, vars: string[]): string {
    const x = any(d - 1, vars);
    return pick([
      `(typeof ${paren(x)})`, `(${x})`, `!${paren(x)}`, `${paren(x)}?.nope`, `${paren(x)}?.[0]`, `(${x} ?? ${any(d - 1, vars)})`,
      `JSON.stringify(${x})`, `String(${x})`, `Boolean(${x})`, `\`${'${'}${x}} and ${'${'}${any(d - 1, vars)}}\``,
      `[${x}] + ${paren(any(d - 1, vars))}`, `${paren(x)}.length`, `${paren(x)}.x`,
    ]);
  }
  function number(d: number, vars: string[]): string {
    if (d <= 0) return pick(['a', 'b', 'o.x', 'xs[0]', 'xs.length', 's.length', ...NUMBERS]);
    const x = (): string => (random() < 0.25 ? any(d - 1, vars) : number(d - 1, vars));
    const f = (): string => paren(x());
    return pick([
      () => `(${f()} ${pick(['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>'])} ${f()})`,
      () => `${f()} ${pick(['+', '-', '*', '/'])} ${f()} ${pick(['+', '-', '*', '/', '%'])} ${f()}`,
      () => `${pick(['-', '+', '~', '- -'])}${f()}`,
      () => `Math.${pick(['floor', 'round', 'abs', 'sqrt', 'sign', 'trunc', 'cos'])}(${x()})`,
      () => `${pick(['Math.max', 'Math.min', 'max', 'min', 'Math.hypot'])}(${x()}, ...${list(d - 1, vars)})`,
      () => `clamp(${x()}, ${x()}, ${x()})`,
      () => `${list(d - 1, vars)}.reduce((${v('p')}, ${v('q')}) => ${number(d - 1, [...vars, last(2), last(1)])}, ${x()})`,
      () => `${paren(list(d - 1, vars))}.${pick(['indexOf', 'lastIndexOf'])}(${x()})`,
      () => `${paren(text(d - 1, vars))}.${pick(['indexOf', 'search', 'charCodeAt', 'localeCompare'])}(${text(d - 1, vars)})`,
      () => `${pick(['parseInt', 'parseFloat', 'Number'])}(${text(d - 1, vars)})`,
    ])();
  }
  function text(d: number, vars: string[]): string {
    if (d <= 0) return pick(['s', 's', ...TEXTS]);
    const x = (): string => paren(text(d - 1, vars));
    const n = (): string => pick(['0', '1', '2', '-1', '3', '7']);
    return pick([
      () => `(${x()} + ${paren(any(d - 1, vars))})`,
      () => `${x()}.${pick(['toUpperCase', 'toLowerCase', 'trim', 'toString', 'normalize'])}()`,
      () => `${x()}.${pick(['slice', 'substring', 'substr'])}(${n()}, ${n()})`,
      () => `${x()}.${pick(['at', 'charAt', 'repeat'])}(${n()})`,
      () => `${x()}.${pick(['padStart', 'padEnd'])}(${n()}, ${x()})`,
      () => `${x()}.replace(${pick([pick(REGEX), x()])}, ${pick([pick(["'<$1|$2>'", "'$&$&'", "'$$'", "'$`-'", "\"$'\"", "'$<w>'", "'$10'"]), `(m, ...r) => m + r.length`])})`,
      () => `${paren(list(d - 1, vars))}.join(${pick(['', x()])})`,
      () => `${paren(number(d - 1, vars))}.${pick([`toFixed(${n()})`, 'toString(2)', 'toString()'])}`,
      () => `\`<${'${'}${any(d - 1, vars)}}>\``,
    ])();
  }
  function list(d: number, vars: string[]): string {
    if (d <= 0) return pick(['xs', 'ws', 'o.y.z', 'cells.xs', '[]', '[1, 2, 3]', "['x', 1, null]"]);
    const x = (): string => paren(list(d - 1, vars));
    const arrow = (body: (vars: string[]) => string): string => {
      const names = random() < 0.4 ? [v('i')] : [v('i'), v('j')];
      const head = names.length === 1 && random() < 0.7 ? names[0]! : `(${names.join(', ')})`;
      return `${head} => ${body([...vars, ...names])}`;
    };
    return pick([
      () => `[${any(d - 1, vars)}, ${any(d - 1, vars)}]`,
      () => `[...${x()}, ${any(d - 1, vars)}]`,
      () => `${x()}.map(${arrow((w) => wrapObject(any(d - 1, w)))})`,
      () => `${x()}.${pick(['filter', 'some', 'every', 'find', 'findIndex', 'flatMap', 'findLast'])}(${arrow((w) => wrapObject(pick([bool, any])(d - 1, w)))})`,
      () => `[...${x()}].sort(${pick(['', arrow((w) => `${w.at(-1)} < ${w.at(-2) ?? 0} ? 1 : -1`)])})`,
      () => `${x()}.slice(${pick(['0', '1', '-2'])}, ${pick(['2', '-1', '9'])})`,
      () => `${x()}.concat(${any(d - 1, vars)})`,
      () => `${x()}.flat()`,
      () => `${paren(text(d - 1, vars))}.split(${pick([pick(REGEX), pick(TEXTS)])})`,
      () => `Array.from({ length: ${pick(['0', '3', '5'])} }, ${arrow((w) => wrapObject(any(d - 1, w)))})`,
      () => `Object.${pick(['keys', 'values', 'entries'])}(${any(d - 1, vars)})`,
      () => `[...new Set(${x()})]`,
      () => `[...${paren(text(d - 1, vars))}.matchAll(${pick(['/l/g', '/(o)(.)/g'])})].map(m => m.index)`,
    ])();
  }
  function bool(d: number, vars: string[]): string {
    const x = (): string => paren(any(d - 1, vars));
    return pick([
      () => `(${x()} ${pick(['<', '>', '<=', '>=', '==', '!=', '===', '!=='])} ${x()})`,
      () => `(${x()} ${pick(['&&', '||'])} ${x()})`,
      () => `${paren(list(d - 1, vars))}.includes(${any(d - 1, vars)})`,
      () => `${pick(REGEX)}.test(${any(d - 1, vars)})`,
      () => `Array.isArray(${any(d - 1, vars)})`,
      () => `isNaN(${any(d - 1, vars)})`,
      () => `(${pick(["'x'", "'k'", '0'])} in ${x()})`,
    ])();
  }
  function object(d: number, vars: string[]): string {
    return `({ k: ${any(d - 1, vars)}, ${pick(['a', "'q r': 1", `['x' + 1]: ${any(d - 1, vars)}`, '...o', `...${paren(any(d - 1, vars))}`])} })`;
  }
  function choice(d: number, vars: string[]): string {
    return `(${any(d - 1, vars)} ? ${any(d - 1, vars)} : ${any(d - 1, vars)})`;
  }
  function member(d: number, vars: string[]): string {
    return pick([
      () => `${paren(any(d - 1, vars))}[${any(d - 1, vars)}]`,
      () => `(({ x: ${v('g')} = 5, ...${v('h')} }) => ${wrapObject(any(d - 1, [...vars, last(2), last(1)]))})(${any(d - 1, vars)})`,
      () => `(([${v('g')}, ${v('h')} = 2]) => ${wrapObject(any(d - 1, [...vars, last(2), last(1)]))})(${list(d - 1, vars)})`,
    ])();
  }

  const names: string[] = [];
  const v = (letter: string): string => {
    const name = `${letter}${++fresh}`;
    names.push(name);
    return name;
  };
  const last = (n: number): string => names[names.length - n]!;
  return any(depth, []);
}

const paren = (text: string): string => (/^[\w.]+$/.test(text) && !/^[\d.]/.test(text) ? text : `(${text})`);
/** `{}` at the start of an arrow body would be a block. */
const wrapObject = (text: string): string => (text.startsWith('{') ? `(${text})` : text);
