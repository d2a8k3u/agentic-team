import { isAssignment, NESTING_CAP, type SimpleCommand, simpleCommands } from "./shell_words.ts";

export const DEFERRED_FORMS = [
  "rm-recursive",
  "find-delete",
  "git-clean-force",
  "git-branch-delete-force",
  "git-worktree-remove-force",
] as const;

export type DeferredForm = (typeof DEFERRED_FORMS)[number];

export type Ruling =
  | { readonly kind: "none" }
  | { readonly kind: "defer"; readonly form: DeferredForm }
  | { readonly kind: "push" }
  | { readonly kind: "split"; readonly beside: "push" | "other" };

type Effect = DeferredForm | "push" | "other";

interface OptionTable {
  readonly valueOptions: ReadonlySet<string>;
  readonly attachedValueOptions: ReadonlySet<string>;
}

interface Wrapper extends OptionTable {
  readonly operands: number;
}

interface WrapperUse {
  readonly wrapper: Wrapper;
  readonly optionsAt: number;
}

interface ExecutedCommand {
  readonly primary: string;
  readonly command: readonly string[];
}

interface RetroCall {
  readonly words: readonly string[];
  readonly heredocWord: string | null;
}

const PLUGIN_NAMESPACE = "agentic-team:";
const REASON_PREFIX = `${PLUGIN_NAMESPACE} nothing in this call ran. `;
const DEFER_RECORDED_REASON =
  "Deferred to the handover gate. Continue. Do not reach the same result another way. Task impossible without it → Q to user";
const DEFER_UNRECORDED_REASON = "Not recorded: raise Q to user";
const PUSH_REASON = "git push is never deferred: raise Q to user";
const SPLIT_PUSH_REASON = "Not recorded: call holds git push and a deferred command, split it";
const SPLIT_OTHER_REASON =
  "Not recorded: run the other commands without the delete; send the delete alone, with literal paths, to defer it";

export const RETRO_AGENT = "agentic-team:retro";
const RETRO_INTERPRETER = "node";
const RETRO_BOOK_SCRIPT = "book.ts";
const RETRO_BOOK_COMMANDS: readonly string[] = [
  "check",
  "next",
  "show",
  "status",
  "ids",
  "metrics",
];
const RETRO_RECORD_SCRIPT = "retro.ts";
const RETRO_RECORD_COMMAND = "record";
const RETRO_STOP_OPTION = "--stop";
const RETRO_WORD_CAP = 8;
const RETRO_TOKEN =
  /(?:^| +)(?:(?<bare>[A-Za-z0-9_./:@+=-]+)|'(?<single>[^'"$`\\]*)'|"(?<double>[^'"$`\\]*)"|<<'(?<heredoc>[A-Za-z0-9_]+)')(?= |$)/gy;
const LINE_FEED = "\n";
export const RETRO_REASON = `${PLUGIN_NAMESPACE} nothing in this call ran: retro runs only ${RETRO_BOOK_SCRIPT} ${RETRO_BOOK_COMMANDS.join("|")} and ${RETRO_RECORD_SCRIPT} ${RETRO_RECORD_COMMAND}`;
export const OVERSIZED_REASON = `${PLUGIN_NAMESPACE} nothing in this call ran: the call is over 1 MiB. Write the data to a file first, then run a short command`;

const SUSPECT_TEXTS: readonly string[] = ["rm", "find", "git"];
const REPLAYABLE: ReadonlySet<string> = new Set([
  "cd",
  "pwd",
  "true",
  ":",
  "echo",
  "printf",
  "test",
  "[",
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
]);
const NO_VALUE_OPTIONS: ReadonlySet<string> = new Set();
const FLAGS_ONLY: OptionTable = {
  valueOptions: NO_VALUE_OPTIONS,
  attachedValueOptions: NO_VALUE_OPTIONS,
};
const COMMAND_PREFIX: Wrapper = { ...FLAGS_ONLY, operands: 0 };
const WRAPPERS: ReadonlyMap<string, Wrapper> = new Map([
  [
    "sudo",
    {
      valueOptions: new Set([
        "-C",
        "-D",
        "-g",
        "-h",
        "-p",
        "-R",
        "-r",
        "-T",
        "-t",
        "-U",
        "-u",
        "--chdir",
        "--chroot",
        "--close-from",
        "--command-timeout",
        "--group",
        "--host",
        "--other-user",
        "--prompt",
        "--role",
        "--type",
        "--user",
      ]),
      attachedValueOptions: NO_VALUE_OPTIONS,
      operands: 0,
    },
  ],
  [
    "env",
    {
      valueOptions: new Set([
        "-C",
        "-P",
        "-a",
        "-u",
        "--argv0",
        "--chdir",
        "--env0-from",
        "--unset",
      ]),
      attachedValueOptions: NO_VALUE_OPTIONS,
      operands: 0,
    },
  ],
  [
    "timeout",
    {
      valueOptions: new Set(["-k", "-s", "--kill-after", "--signal"]),
      attachedValueOptions: NO_VALUE_OPTIONS,
      operands: 1,
    },
  ],
  ["nohup", COMMAND_PREFIX],
  ["rtk", COMMAND_PREFIX],
  ["rtk proxy", COMMAND_PREFIX],
  [
    "xargs",
    {
      valueOptions: new Set([
        "-a",
        "-d",
        "-E",
        "-I",
        "-J",
        "-L",
        "-n",
        "-P",
        "-R",
        "-S",
        "-s",
        "--arg-file",
        "--delimiter",
        "--max-args",
        "--max-chars",
        "--max-procs",
        "--process-slot-var",
      ]),
      attachedValueOptions: new Set(["-e", "-i", "-l"]),
      operands: 0,
    },
  ],
]);
const INLINE_SHELLS: ReadonlySet<string> = new Set(["bash", "sh"]);
const SHELL_OPTION = /^[-+]./u;
const SHELL_VALUE_CLUSTER = /^[-+][A-Za-z]*[oO]/u;
const SHELL_VALUE_OPTIONS: ReadonlySet<string> = new Set(["--rcfile", "--init-file"]);
const GIT_GLOBAL_OPTIONS: OptionTable = {
  valueOptions: new Set([
    "-C",
    "-c",
    "--attr-source",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--work-tree",
  ]),
  attachedValueOptions: NO_VALUE_OPTIONS,
};
const GIT_SUBCOMMAND_OPTIONS: ReadonlyMap<string, OptionTable> = new Map([
  ["clean", { valueOptions: new Set(["-e", "--exclude"]), attachedValueOptions: NO_VALUE_OPTIONS }],
]);
const OPTIONS_END = "--";
const FIND_DELETE = "-delete";
const FIND_EXEC = "-exec";
const FIND_COMMAND_PRIMARIES: ReadonlySet<string> = new Set([
  FIND_EXEC,
  "-execdir",
  "-ok",
  "-okdir",
]);
const FIND_COMMAND_ENDS: ReadonlySet<string> = new Set([";", "+"]);
const FIND_FILE_OUTPUT_PREFIX = "-fprint";
const FIND_FILE_LISTING = "-fls";

export function rulingOf(command: string): Ruling {
  if (!SUSPECT_TEXTS.some((text) => command.includes(text))) return { kind: "none" };
  const effects = scriptEffects(command, 0, new RescanAllowance(command));
  const form = effects.find(isDeferredForm);
  if (effects.includes("push")) {
    return form === undefined ? { kind: "push" } : { kind: "split", beside: "push" };
  }
  if (form === undefined) return { kind: "none" };
  return effects.includes("other") ? { kind: "split", beside: "other" } : { kind: "defer", form };
}

export function reasonFor(
  ruling: Exclude<Ruling, { readonly kind: "none" }>,
  recorded: boolean,
): string {
  return `${REASON_PREFIX}${reasonText(ruling, recorded)}`;
}

export function flowAgentRole(
  agentId: unknown,
  agentType: unknown,
  roles: ReadonlySet<string>,
): string | null {
  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof agentType !== "string" || !agentType.startsWith(PLUGIN_NAMESPACE)) return null;
  const role = agentType.slice(PLUGIN_NAMESPACE.length);
  return roles.has(role) ? role : null;
}

export function retroMayRun(command: string, scriptsDir: string): boolean {
  const [commandLine = "", ...laterLines] = withoutFinalLineFeed(command).split(LINE_FEED);
  const call = retroCallOf(commandLine);
  if (call === null) return false;
  const [interpreter, script, subcommand = "", ...args] = call.words;
  if (interpreter !== RETRO_INTERPRETER || [subcommand, ...args].some(stopsRun)) return false;
  if (script === `${scriptsDir}/${RETRO_BOOK_SCRIPT}`) {
    const readsBook = RETRO_BOOK_COMMANDS.includes(subcommand);
    return readsBook && call.heredocWord === null && laterLines.length === 0;
  }
  if (script !== `${scriptsDir}/${RETRO_RECORD_SCRIPT}`) return false;
  if (subcommand !== RETRO_RECORD_COMMAND) return false;
  if (call.heredocWord === null) return laterLines.length === 0;
  return laterLines.indexOf(call.heredocWord) === laterLines.length - 1 && laterLines.length > 0;
}

function withoutFinalLineFeed(command: string): string {
  return command.endsWith(LINE_FEED) ? command.slice(0, -LINE_FEED.length) : command;
}

function stopsRun(word: string): boolean {
  return word.startsWith(RETRO_STOP_OPTION);
}

function retroCallOf(commandLine: string): RetroCall | null {
  const words: string[] = [];
  let heredocWord: string | null = null;
  let consumedChars = 0;
  for (const token of commandLine.matchAll(RETRO_TOKEN)) {
    if (heredocWord !== null || words.length === RETRO_WORD_CAP) return null;
    const { bare, single, double, heredoc } = token.groups ?? {};
    if (heredoc === undefined) words.push(bare ?? single ?? double ?? "");
    else heredocWord = heredoc;
    consumedChars += token[0].length;
  }
  return consumedChars === commandLine.length ? { words, heredocWord } : null;
}

function reasonText(ruling: Exclude<Ruling, { readonly kind: "none" }>, recorded: boolean): string {
  if (ruling.kind === "push") return PUSH_REASON;
  if (ruling.kind === "defer") return recorded ? DEFER_RECORDED_REASON : DEFER_UNRECORDED_REASON;
  return ruling.beside === "push" ? SPLIT_PUSH_REASON : SPLIT_OTHER_REASON;
}

function isDeferredForm(effect: Effect): effect is DeferredForm {
  return (DEFERRED_FORMS as readonly string[]).includes(effect);
}

function scriptEffects(
  script: string,
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  return simpleCommands(script).flatMap((command) => commandEffects(command, depth, allowance));
}

function commandEffects(
  command: SimpleCommand,
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  const effects = programEffects(unwrapped(command.words), depth, allowance);
  return command.writes ? [...effects, "other"] : effects;
}

function programEffects(
  words: readonly string[],
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  const program = programOf(words);
  if (program === "rm") return [removesRecursively(words) ? "rm-recursive" : "other"];
  if (program === "find") return findEffects(words, depth, allowance);
  if (program === "git") return [gitEffect(words)];
  if (INLINE_SHELLS.has(program)) return inlineShellEffects(words, depth, allowance);
  return REPLAYABLE.has(program) ? [] : ["other"];
}

function programOf(words: readonly string[]): string {
  return programNamed(words[0] ?? "");
}

function programNamed(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function unwrapped(words: readonly string[]): readonly string[] {
  let start = 0;
  for (let use = wrapperUseAt(words, start); use !== null; use = wrapperUseAt(words, start)) {
    start = afterOptions(words, use.optionsAt, use.wrapper) + use.wrapper.operands;
    while (isAssignment(words[start] ?? "")) start += 1;
  }
  return words.slice(start);
}

function wrapperUseAt(words: readonly string[], start: number): WrapperUse | null {
  const program = programNamed(words[start] ?? "");
  const plain = WRAPPERS.get(program);
  if (plain === undefined) return null;
  const subcommandAt = afterOptions(words, start + 1, plain);
  const withSubcommand = WRAPPERS.get(`${program} ${words[subcommandAt] ?? ""}`);
  return withSubcommand === undefined
    ? { wrapper: plain, optionsAt: start + 1 }
    : { wrapper: withSubcommand, optionsAt: subcommandAt + 1 };
}

function afterOptions(words: readonly string[], start: number, table: OptionTable): number {
  let index = start;
  while (index < words.length) {
    const option = words[index] ?? "";
    if (!option.startsWith("-")) break;
    index += 1;
    if (option === OPTIONS_END) break;
    if (takesNextWord(option, table)) index += 1;
  }
  return index;
}

function takesNextWord(option: string, table: OptionTable): boolean {
  if (option.startsWith("--")) return table.valueOptions.has(option);
  const valueLetterAt = firstValueLetterAt(option, table);
  return (
    valueLetterAt === option.length - 1 &&
    table.valueOptions.has(`-${option.charAt(valueLetterAt)}`)
  );
}

function firstValueLetterAt(cluster: string, table: OptionTable): number {
  for (let at = 1; at < cluster.length; at += 1) {
    const short = `-${cluster.charAt(at)}`;
    if (table.valueOptions.has(short) || table.attachedValueOptions.has(short)) return at;
  }
  return cluster.length;
}

function withoutAttachedValue(option: string, table: OptionTable): string {
  return option.startsWith("--") ? option : option.slice(0, firstValueLetterAt(option, table) + 1);
}

function optionsOf(args: readonly string[], table: OptionTable): readonly string[] {
  const options: string[] = [];
  let index = 0;
  while (index < args.length) {
    const word = args[index] ?? "";
    index += 1;
    if (word === OPTIONS_END) break;
    if (!word.startsWith("-")) continue;
    options.push(withoutAttachedValue(word, table));
    if (takesNextWord(word, table)) index += 1;
  }
  return options;
}

function clusterHolds(option: string, letter: string): boolean {
  return option.startsWith("-") && !option.startsWith("--") && option.includes(letter);
}

function holdsLetter(options: readonly string[], letter: string): boolean {
  return options.some((option) => clusterHolds(option, letter));
}

function holdsOption(options: readonly string[], long: string, letter: string): boolean {
  return options.includes(long) || holdsLetter(options, letter);
}

function removesRecursively(words: readonly string[]): boolean {
  const options = optionsOf(words.slice(1), FLAGS_ONLY);
  return holdsOption(options, "--recursive", "r") || holdsLetter(options, "R");
}

function gitEffect(words: readonly string[]): Effect {
  const subcommandAt = afterOptions(words, 1, GIT_GLOBAL_OPTIONS);
  const subcommand = words[subcommandAt] ?? "";
  const args = words.slice(subcommandAt + 1);
  const options = optionsOf(args, GIT_SUBCOMMAND_OPTIONS.get(subcommand) ?? FLAGS_ONLY);
  const forces = holdsOption(options, "--force", "f");
  switch (subcommand) {
    case "push":
      return "push";
    case "clean":
      return forces && !holdsOption(options, "--dry-run", "n") ? "git-clean-force" : "other";
    case "branch":
      return holdsLetter(options, "D") || (forces && holdsOption(options, "--delete", "d"))
        ? "git-branch-delete-force"
        : "other";
    case "worktree":
      return forces && args.find((word) => !word.startsWith("-")) === "remove"
        ? "git-worktree-remove-force"
        : "other";
    default:
      return "other";
  }
}

function findEffects(
  words: readonly string[],
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  const commands = executedCommands(words);
  const writesFile = words.some(
    (word) => word.startsWith(FIND_FILE_OUTPUT_PREFIX) || word === FIND_FILE_LISTING,
  );
  const deletes =
    words.includes(FIND_DELETE) ||
    commands.some(({ primary, command }) => primary === FIND_EXEC && runsRm(command));
  const others = commands.filter(({ command }) => !runsRm(command));
  const onlyDeletes = deletes && others.length === 0;
  const besidesDeletes = writesFile || (commands.length > 0 && !onlyDeletes);
  return [
    ...(deletes ? (["find-delete"] as const) : []),
    ...others.flatMap((executed) => executedEffects(executed, depth, allowance)),
    ...(besidesDeletes ? (["other"] as const) : []),
  ];
}

function executedEffects(
  { primary, command }: ExecutedCommand,
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  if (primary !== FIND_EXEC || depth >= NESTING_CAP) return ["other"];
  return programEffects(unwrapped(command), depth + 1, allowance);
}

function runsRm(words: readonly string[]): boolean {
  return programOf(unwrapped(words)) === "rm";
}

function executedCommands(words: readonly string[]): readonly ExecutedCommand[] {
  const commands: ExecutedCommand[] = [];
  let index = 1;
  while (index < words.length) {
    const primary = words[index] ?? "";
    index += 1;
    if (!FIND_COMMAND_PRIMARIES.has(primary)) continue;
    const start = index;
    while (index < words.length && !FIND_COMMAND_ENDS.has(words[index] ?? "")) index += 1;
    commands.push({ primary, command: words.slice(start, index) });
  }
  return commands;
}

function inlineShellEffects(
  words: readonly string[],
  depth: number,
  allowance: RescanAllowance,
): readonly Effect[] {
  const script = inlineScriptOf(words);
  if (script === null || depth >= NESTING_CAP || !allowance.covers(script)) return ["other"];
  return scriptEffects(script, depth + 1, allowance);
}

function inlineScriptOf(words: readonly string[]): string | null {
  let runsScriptText = false;
  let index = 1;
  while (SHELL_OPTION.test(words[index] ?? "")) {
    const option = words[index] ?? "";
    index += 1;
    if (option === OPTIONS_END) break;
    runsScriptText ||= clusterHolds(option, "c");
    if (SHELL_VALUE_OPTIONS.has(option) || SHELL_VALUE_CLUSTER.test(option)) index += 1;
  }
  return runsScriptText ? (words[index] ?? null) : null;
}

class RescanAllowance {
  private remainingChars: number;

  constructor(command: string) {
    this.remainingChars = command.length * NESTING_CAP;
  }

  covers(script: string): boolean {
    if (script.length > this.remainingChars) return false;
    this.remainingChars -= script.length;
    return true;
  }
}
