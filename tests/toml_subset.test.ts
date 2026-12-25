import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_NESTING_DEPTH,
  parseToml,
  TomlRefusal,
  type TomlValue,
} from "../skills/agentic-team-flow/scripts/toml_subset.ts";

type Fact = string | number | boolean | readonly Fact[] | { readonly [key: string]: Fact };

const PYPROJECT = String.raw`# project metadata
[project]
name = "shop"
version = "1.2.3"
dependencies = [
  "django>=5.0",  # web
  'pytest',
]

[tool.pytest.ini_options]
DJANGO_SETTINGS_MODULE = "shop.settings"
addopts = """
-q \
   --strict-markers
"""
testpaths = ["tests", "integration"]
markers.slow = "slow tests"

[tool.ruff]
line-length = 100
lint.select = ["E", "F"]
"lint".ignore = []
'per-file-ignores' = { "tests/*" = ["S101"] }
version-pattern = '''\d+\.\d+'''
banner = '''
first
second'''
`;

const PYPROJECT_TOMLLIB_FACTS: Fact = {
  project: { name: "shop", version: "1.2.3", dependencies: ["django>=5.0", "pytest"] },
  tool: {
    pytest: {
      ini_options: {
        DJANGO_SETTINGS_MODULE: "shop.settings",
        addopts: "-q --strict-markers\n",
        testpaths: ["tests", "integration"],
        markers: { slow: "slow tests" },
      },
    },
    ruff: {
      "line-length": 100,
      lint: { select: ["E", "F"], ignore: [] },
      "per-file-ignores": { "tests/*": ["S101"] },
      "version-pattern": "\\d+\\.\\d+",
      banner: "first\nsecond",
    },
  },
};

const CARGO = String.raw`[package]
name = "app"
edition = "2021"
released = 1979-05-27T07:32:00Z
built = 1979-05-27 07:32:00.999999-07:00
day = 1979-05-27
at = 07:32:00

[workspace]
members = ["core", "cli"]

[dependencies]
serde = { version = "1.0", features = ["derive"], optional = false }
log.version = "0.4"

[[bin]]
name = "app"
path = "src/main.rs"

[[bin]]
name = "tool"

[profile.release]
opt-level = 3
mask = 0xDEAD_beef
mode = 0o755
flags = 0b1101_0110
budget = 1_000_000
negative = -17
ratio = 6.626e-34
scale = +1_0.250_5
limit = inf
low = -inf
unknown = nan
escapes = "tab\there \u00e9 \U0001F600 \"q\" \\"
`;

const CARGO_TOMLLIB_FACTS: Fact = {
  package: {
    name: "app",
    edition: "2021",
    released: "1979-05-27T07:32:00Z",
    built: "1979-05-27 07:32:00.999999-07:00",
    day: "1979-05-27",
    at: "07:32:00",
  },
  workspace: { members: ["core", "cli"] },
  dependencies: {
    serde: { version: "1.0", features: ["derive"], optional: false },
    log: { version: "0.4" },
  },
  bin: [{ name: "app", path: "src/main.rs" }, { name: "tool" }],
  profile: {
    release: {
      "opt-level": 3,
      mask: 3735928559,
      mode: 493,
      flags: 214,
      budget: 1000000,
      negative: -17,
      ratio: 6.626e-34,
      scale: 10.2505,
      limit: Number.POSITIVE_INFINITY,
      low: Number.NEGATIVE_INFINITY,
      unknown: Number.NaN,
      escapes: 'tab\there \u00e9 \u{1F600} "q" \\',
    },
  },
};

const PROTOTYPE_KEYS = `constructor = 1
toString = 1

[__proto__]
polluted = true

[__proto__.tool.ruff]
line-length = 1
`;

const PROTOTYPE_KEYS_TOMLLIB_FACTS = new Map<string, TomlValue>([
  ["constructor", 1],
  ["toString", 1],
  [
    "__proto__",
    new Map<string, TomlValue>([
      ["polluted", true],
      ["tool", new Map([["ruff", new Map([["line-length", 1]])]])],
    ]),
  ],
]);

function tomlValue(fact: Fact): TomlValue {
  if (Array.isArray(fact)) return fact.map(tomlValue);
  if (typeof fact === "object") {
    return new Map(Object.entries(fact).map(([key, value]) => [key, tomlValue(value)]));
  }
  return fact;
}

function nestedArrays(depth: number): string {
  return `a = ${"[".repeat(depth)}${"]".repeat(depth)}\n`;
}

function nestedInlineTables(depth: number): string {
  return `a = ${"{ b = ".repeat(depth)}1${" }".repeat(depth)}\n`;
}

function dottedKey(tables: number): string {
  return `${"a.".repeat(tables)}leaf = 1\n`;
}

function refusedAt(line: number): (error: unknown) => boolean {
  return (error) => error instanceof TomlRefusal && error.line === line;
}

test("pyproject table facts equal tomllib", () => {
  assert.deepEqual(parseToml(PYPROJECT), tomlValue(PYPROJECT_TOMLLIB_FACTS));
});

test("cargo table facts equal tomllib", () => {
  assert.deepEqual(parseToml(CARGO), tomlValue(CARGO_TOMLLIB_FACTS));
});

test("table header inside a multi-line string is text", () => {
  const text = "description = \"\"\"\n[tool.pytest]\n\"\"\"\nnote = '''\n[tool.ruff]\n'''\n";

  assert.deepEqual(
    parseToml(text),
    tomlValue({ description: "[tool.pytest]\n", note: "[tool.ruff]\n" }),
  );
});

test("redefinition is refused", () => {
  const rows: readonly (readonly [string, string, number])[] = [
    ["key twice", "a = 1\nb = 2\na = 3\n", 3],
    ["table twice", "[a]\nx = 1\n[a]\n", 3],
    ["table over a dotted key table", "a.b = 1\n[a]\n", 2],
    ["dotted key into a declared table", "[a.b]\n[a]\nb.c = 1\n", 3],
    ["table over a scalar", "a = 1\n[a.b]\n", 2],
    ["table inside an inline table", "a = { b = 1 }\n[a.c]\n", 2],
    ["dotted key into an inline table", "a = { b = 1 }\na.c = 2\n", 2],
    ["inline table key twice", "a = { b = 1, b = 2 }\n", 1],
    ["inline dotted key into an inline value", "a = { b = { c = 1 }, b.d = 2 }\n", 1],
    ["table over a table array", "[[a]]\n[a]\n", 2],
    ["table array over a table", "[a]\n[[a]]\n", 2],
    ["table array over a value array", "a = []\n[[a]]\n", 2],
  ];

  for (const [name, text, line] of rows) {
    assert.throws(() => parseToml(text), refusedAt(line), name);
  }
});

test("tables reopen only where tomllib allows", () => {
  const text =
    "[a.b]\nx = 1\n[a]\ny = 2\n[[c]]\n[c.d]\nz = 3\n[[c]]\n[c.d]\nz = 4\n[e]\nf.g = 5\nf.h = 6\n[e.f.i]\n";

  assert.deepEqual(
    parseToml(text),
    tomlValue({
      a: { b: { x: 1 }, y: 2 },
      c: [{ d: { z: 3 } }, { d: { z: 4 } }],
      e: { f: { g: 5, h: 6, i: {} } },
    }),
  );
});

test("prototype keys stay data", () => {
  const prototypeKeys = Object.getOwnPropertyNames(Object.prototype);

  assert.deepEqual(parseToml(PROTOTYPE_KEYS), PROTOTYPE_KEYS_TOMLLIB_FACTS);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype), prototypeKeys);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});

test("nesting over the limit is refused", () => {
  const rows: readonly (readonly [string, (depth: number) => string])[] = [
    ["arrays", nestedArrays],
    ["inline tables", nestedInlineTables],
    ["dotted key tables", dottedKey],
  ];

  for (const [name, nested] of rows) {
    assert.equal(parseToml(nested(MAX_NESTING_DEPTH)).has("a"), true, name);
    assert.throws(() => parseToml(nested(MAX_NESTING_DEPTH + 1)), refusedAt(1), name);
  }
});

test("tokens outside the subset are refused", () => {
  const rows: readonly (readonly [string, string, number])[] = [
    ["bare carriage return", "a = 1\rb = 2\n", 1],
    ["unclosed table header", "[tool.ruff\n", 1],
    ["missing value", "a = 1\nb =\n", 2],
    ["two statements on a line", "a = 1 b = 2\n", 1],
    ["leading zero", "a = 01\n", 1],
    ["doubled underscore", "a = 1__0\n", 1],
    ["integer past the exact range", "a = 9007199254740992\n", 1],
    ["day past the month", "a = 2023-02-29\n", 1],
    ["time with an offset and no date", "a = 07:32:00Z\n", 1],
    ["unknown escape", 'a = "\\q"\n', 1],
    ["surrogate escape", 'a = "\\ud800"\n', 1],
    ["newline in a basic string", 'a = "x\ny"\n', 1],
    ["control character in a literal string", "a = 'x\u0001'\n", 1],
    ["unterminated multi-line string", 'a = 1\nb = """\nx\n', 2],
    ["multi-line inline table", "a = { b = 1,\nc = 2 }\n", 1],
    ["inline table trailing comma", "a = { b = 1, }\n", 1],
    ["array without a comma", "a = [1 2]\n", 1],
  ];

  for (const [name, text, line] of rows) {
    assert.throws(() => parseToml(text), refusedAt(line), name);
  }
});

test("lexical forms inside the subset keep their tomllib value", () => {
  const text = String.raw`"quoted key" = 1
bare-key_2 = -0
largest = 9007199254740991
leap = 2024-02-29
lower = 1979-05-27t07:32:00z
fraction = 07:32:00.5
exponent = 1e0_3
quotes = """a"""""
apostrophes = '''a'''''
trimmed = """\
   x \
   y"""
`;

  assert.deepEqual(
    parseToml(`${text}crlf = "z"\r\n`),
    tomlValue({
      "quoted key": 1,
      "bare-key_2": 0,
      largest: 9007199254740991,
      leap: "2024-02-29",
      lower: "1979-05-27t07:32:00z",
      fraction: "07:32:00.5",
      exponent: 1000,
      quotes: 'a""',
      apostrophes: "a''",
      trimmed: "x y",
      crlf: "z",
    }),
  );
});
