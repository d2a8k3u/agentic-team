import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NESTING_CAP,
  type SimpleCommand,
  simpleCommands,
} from "../skills/agentic-team-flow/scripts/shell_words.ts";

type WordsCase = readonly [source: string, words: readonly (readonly string[])[]];

const NESTED_HEREDOCS = 20_000;

function wordsOf(source: string): readonly (readonly string[])[] {
  return simpleCommands(source).map((command) => command.words);
}

function assertWords(cases: readonly WordsCase[]): void {
  assert.deepEqual(
    cases.map(([source]) => [source, wordsOf(source)]),
    cases.map(([source, words]) => [source, words]),
  );
}

function nested(levels: number, innermost: string): string {
  return `${"$(".repeat(levels)}${innermost}${")".repeat(levels)}`;
}

test("splits commands and removes quotes", () => {
  const separators = [";", "|", "|&", "&", "&&", "||", "\n"];

  assertWords([
    ...separators.map(
      (separator): WordsCase => [
        `a x${separator}b y`,
        [
          ["a", "x"],
          ["b", "y"],
        ],
      ],
    ),
    ["(cd x; ls) && pwd", [["cd", "x"], ["ls"], ["pwd"]]],
    [`a "b c" 'd'\\''e' f\\ g`, [["a", "b c", "d'e", "f g"]]],
    [`echo "a \\"b\\" \\$c \\d" ""`, [["echo", 'a "b" $c \\d', ""]]],
    [`echo $'it\\'s \\\\' "$'a"; ls`, [["echo", "it's \\", "$'a"], ["ls"]]],
    [
      'A=1 B="x y" make; if ! time test -d x; then ls; else pwd; fi',
      [["make"], ["test", "-d", "x"], ["ls"], ["pwd"]],
    ],
    ["A=1; { ls; }", [["ls"]]],
    ["while true; do ls; done", [["true"], ["ls"]]],
    ["ls # rm -rf x\npwd", [["ls"], ["pwd"]]],
    ["echo a#b", [["echo", "a#b"]]],
    ["ls \\\n -l; p\\\nwd", [["ls", "-l"], ["pwd"]]],
    [
      "for d in a b; do ls $d; done",
      [
        ["for", "d", "in", "a", "b"],
        ["ls", "$d"],
      ],
    ],
  ]);
});

test("heredoc bodies are not commands", () => {
  assertWords([
    ["cat <<EOF\nrm -rf x\nEOF\nls", [["cat"], ["ls"]]],
    ["cat <<'EOF'\n$(rm -rf x) don't\nEOF\nls", [["cat"], ["ls"]]],
    ['cat <<"EOF"\n$(rm -rf x)\nEOF\nls', [["cat"], ["ls"]]],
    ["cat <<\\EOF\n`rm -rf x`\nEOF\nls", [["cat"], ["ls"]]],
    ["cat <<EOF\n\\$(rm -rf x) \\`git push\\`\nEOF\nls", [["cat"], ["ls"]]],
    ["cat <<-EOF\n\trm -rf x\n\tEOF\nls", [["cat"], ["ls"]]],
    ["cat <<A <<B | grep x\nrm one\nA\nrm two\nB\nls", [["cat"], ["grep", "x"], ["ls"]]],
    ["x=$(cat <<'EOF'\nrm -rf x\nEOF)\nls", [["cat"], ["ls"]]],
    ["x=$(cat <<-EOF\n\trm\n\tEOF); ls", [["cat"], ["ls"]]],
    ["x=`cat <<'EOF'\nrm -rf x\nEOF`\nls", [["cat"], ["ls"]]],
    ["(cat <<EOF\nEOF)\nEOF\n)\nls", [["cat"], ["ls"]]],
    ["x=$(cat <<EOF)\nls\nEOF", [["cat"], ["ls"], ["EOF"]]],
    ["cat <<EOF $(pwd)\nrm\nEOF\nls", [["pwd"], ["cat", "$(pwd)"], ["ls"]]],
    ["cat <<< rm; ls", [["cat"], ["ls"]]],
    ["(( y = x << 2 ))\nls", [["y", "=", "x", "2"], ["ls"]]],
    ["echo $((x<<2))\nls", [["x", "2"], ["echo", "$((x<<2))"], ["ls"]]],
    ["(( x )); cat <<EOF\nrm\nEOF\nls", [["x"], ["cat"], ["ls"]]],
  ]);
});

test("command substitutions are commands", () => {
  const message = "$(cat <<'EOF'\ndon't rm -rf x\nEOF\n)";

  assertWords([
    [
      "echo $(ls a)/b",
      [
        ["ls", "a"],
        ["echo", "$(ls a)/b"],
      ],
    ],
    [
      "echo `ls a`",
      [
        ["ls", "a"],
        ["echo", "`ls a`"],
      ],
    ],
    [
      'echo "x $(ls a) y"',
      [
        ["ls", "a"],
        ["echo", "x $(ls a) y"],
      ],
    ],
    [
      'echo "`ls a`"',
      [
        ["ls", "a"],
        ["echo", "`ls a`"],
      ],
    ],
    ["echo '$(ls a) `pwd`'", [["echo", "$(ls a) `pwd`"]]],
    [
      "cat <<EOF\ndon't $(rm -rf x) `git push`\nEOF\nls",
      [["cat"], ["rm", "-rf", "x"], ["git", "push"], ["ls"]],
    ],
    ["cat <<-EOF\n\t$(ls a)\n\tEOF\npwd", [["cat"], ["ls", "a"], ["pwd"]]],
    [
      "cat <<$(echo 'E')\n$(ls a)\n$(echo 'E')\npwd",
      [["echo", "E"], ["cat"], ["ls", "a"], ["pwd"]],
    ],
    ["cat <<EOF\n$(ls a\nEOF\npwd", [["cat"], ["ls", "a"], ["pwd"]]],
    ["echo $( (cd x; ls) ); pwd", [["cd", "x"], ["ls"], ["echo", "$( (cd x; ls) )"], ["pwd"]]],
    [`git commit -m "${message}"`, [["cat"], ["git", "commit", "-m", message]]],
  ]);
});

test("substitutions deeper than the cap are not scanned", () => {
  const programs = (source: string) => wordsOf(source).map((words) => words[0]);

  const atCap = programs(`${nested(NESTING_CAP, "ls")}; pwd`);
  const pastCap = programs(`${nested(NESTING_CAP + 1, "ls 'a)' \"b)\"")}; pwd`);

  assert.equal(NESTING_CAP, 8);
  assert.equal(atCap.includes("ls"), true);
  assert.equal(atCap.includes("$("), false);
  assert.equal(pastCap.includes("ls"), false);
  assert.equal(pastCap.includes("$("), true);
  assert.equal(pastCap.at(-1), "pwd");
});

test("writes tells output files from null and descriptors", () => {
  const ls = (writes: boolean): SimpleCommand => ({ words: ["ls"], writes });
  const cases: readonly (readonly [string, readonly SimpleCommand[]])[] = [
    ["ls > f", [ls(true)]],
    ["ls >> f", [ls(true)]],
    ["ls &> f", [ls(true)]],
    ["ls &>> f", [ls(true)]],
    ["ls 2> f", [ls(true)]],
    ["ls >| f", [ls(true)]],
    ["ls >& f", [ls(true)]],
    ["ls 2>/dev/null", [ls(false)]],
    ["ls 2>&1", [ls(false)]],
    ["ls > /dev/null", [ls(false)]],
    ["ls &>/dev/null", [ls(false)]],
    ["ls >&-", [ls(false)]],
    ["ls < f", [ls(false)]],
    ["ls > /dev/null; ls > f", [ls(false), ls(true)]],
    ["ls 2 > f", [{ words: ["ls", "2"], writes: true }]],
    ["> f", [{ words: [], writes: true }]],
  ];

  assert.deepEqual(
    cases.map(([source]) => [source, simpleCommands(source)]),
    cases.map(([source, commands]) => [source, commands]),
  );
});

test("odd input never throws", () => {
  assertWords([
    ["", []],
    [";;&&||\n()", []],
    ["echo 'a b; rm", [["echo", "a b; rm"]]],
    ['echo "a b; rm', [["echo", "a b; rm"]]],
    ["echo \\", [["echo", "\\"]]],
    ["echo a\0b", [["echo", "a\0b"]]],
    ["cat <<EOF\nrm -rf x", [["cat"]]],
  ]);
  const heredocsNestedInSubstitutions = "cat <<A\n$(".repeat(NESTED_HEREDOCS);
  for (const source of [
    "$(",
    "`",
    '"$(',
    "<<",
    ">",
    "<",
    "&>",
    "2>",
    "$(`$(`",
    heredocsNestedInSubstitutions,
  ]) {
    assert.doesNotThrow(() => simpleCommands(source), source);
  }
});
