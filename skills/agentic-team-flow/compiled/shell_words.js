export const NESTING_CAP = 8;
const NO_ARITHMETIC = 0;
const LEFT_SHIFT = "<<";
const UNSCANNED_PROGRAM = "$(";
const NULL_DEVICE = "/dev/null";
const CLOSED_DESCRIPTOR = "-";
const BLANKS = " \t";
const WORD_ENDS = " \t\n;&|()<>";
const REDIRECTION_STARTS = "<>";
const ESCAPABLE_IN_DOUBLE_QUOTES = '$`"\\';
const ESCAPABLE_IN_ANSI_QUOTES = "'\"\\";
const DROPPED_KEYWORDS = new Set([
    "if",
    "then",
    "else",
    "elif",
    "fi",
    "do",
    "done",
    "while",
    "until",
    "time",
    "!",
    "{",
    "}",
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/u;
const DESCRIPTOR = /^[0-9]+$/u;
const LEADING_TABS = /^\t+/u;
const QUOTED_DELIMITER = /^[\w.-]*['"\\][\w.'"\\-]*$/u;
export function isAssignment(word) {
    return ASSIGNMENT.test(word);
}
export function simpleCommands(source) {
    const commands = [];
    new ShellScanner(source, commands).scanList(0, null);
    return commands;
}
class ShellScanner {
    source;
    commands;
    position = 0;
    pendingHeredocs = [];
    constructor(source, commands) {
        this.source = source;
        this.commands = commands;
    }
    scanList(depth, closer) {
        let words = [];
        let writes = false;
        let openSubshells = 0;
        let arithmeticLevel = NO_ARITHMETIC;
        const endCommand = () => {
            this.emit(words, writes);
            words = [];
            writes = false;
        };
        while (!this.atEnd()) {
            const char = this.peek();
            if (BLANKS.includes(char)) {
                this.advance(1);
            }
            else if (char === "\\" && this.peek(1) === "\n") {
                this.advance(2);
            }
            else if (char === "\n") {
                endCommand();
                this.advance(1);
                this.scanHeredocBodies(depth, closer);
            }
            else if (char === "#") {
                this.skipComment();
            }
            else if (char === closer && (closer === "`" || openSubshells === 0)) {
                this.advance(1);
                break;
            }
            else if (char === "(") {
                endCommand();
                openSubshells += 1;
                if (arithmeticLevel === NO_ARITHMETIC && this.atDoubledParenthesis()) {
                    arithmeticLevel = openSubshells;
                }
                this.advance(1);
            }
            else if (char === ")") {
                endCommand();
                openSubshells = Math.max(0, openSubshells - 1);
                if (openSubshells < arithmeticLevel)
                    arithmeticLevel = NO_ARITHMETIC;
                this.advance(1);
            }
            else if (arithmeticLevel !== NO_ARITHMETIC && this.atLeftShift()) {
                this.advance(LEFT_SHIFT.length);
            }
            else if (char === ";" || char === "|" || (char === "&" && this.peek(1) !== ">")) {
                endCommand();
                this.advance(1);
            }
            else if (char === "&" || this.atRedirection()) {
                writes = this.scanRedirection(depth, closer) || writes;
            }
            else {
                const word = this.readWord(depth, closer);
                if (!(DESCRIPTOR.test(word) && this.atRedirection()))
                    words.push(word);
            }
        }
        endCommand();
    }
    scanExpansions(depth) {
        while (!this.atEnd()) {
            if (this.peek() === "\\")
                this.advance(2);
            else if (this.atSubstitution())
                this.substitution(depth);
            else
                this.advance(1);
        }
    }
    emit(words, writes) {
        const first = words.findIndex((word) => !DROPPED_KEYWORDS.has(word) && !isAssignment(word));
        if (first !== -1)
            this.commands.push({ words: words.slice(first), writes });
        else if (writes)
            this.commands.push({ words: [], writes });
    }
    scanRedirection(depth, closer) {
        if (this.peek() === "<") {
            this.scanInput(depth, closer);
            return false;
        }
        if (this.peek() === "&")
            this.advance(1);
        this.advance(1);
        if (this.peek() === ">" || this.peek() === "|")
            this.advance(1);
        const duplicates = this.peek() === "&";
        if (duplicates)
            this.advance(1);
        const target = this.readTarget(depth, closer);
        if (target === null)
            return false;
        if (duplicates && (DESCRIPTOR.test(target) || target === CLOSED_DESCRIPTOR))
            return false;
        return target !== NULL_DEVICE;
    }
    scanInput(depth, closer) {
        if (this.source.startsWith("<<<", this.position)) {
            this.advance(3);
            this.readTarget(depth, closer);
            return;
        }
        if (!this.source.startsWith("<<", this.position)) {
            this.advance(1);
            if (this.peek() === "&" || this.peek() === ">")
                this.advance(1);
            this.readTarget(depth, closer);
            return;
        }
        this.advance(2);
        const stripsTabs = this.peek() === "-";
        if (stripsTabs)
            this.advance(1);
        this.skipBlanks();
        const wordStart = this.position;
        const delimiter = this.readTarget(depth, closer);
        if (delimiter === null)
            return;
        const expandsBody = !QUOTED_DELIMITER.test(this.source.slice(wordStart, this.position));
        this.pendingHeredocs.push({ delimiter, stripsTabs, expandsBody });
    }
    readTarget(depth, closer) {
        this.skipBlanks();
        return this.atWordEnd(closer) ? null : this.readWord(depth, closer);
    }
    skipBlanks() {
        while (!this.atEnd() && BLANKS.includes(this.peek()))
            this.advance(1);
    }
    readWord(depth, closer) {
        let word = "";
        while (!this.atWordEnd(closer)) {
            const char = this.peek();
            if (char === "\\")
                word += this.escaped();
            else if (char === "'")
                word += this.singleQuoted();
            else if (char === "$" && this.peek(1) === "'")
                word += this.ansiQuoted();
            else if (char === '"')
                word += this.doubleQuoted(depth);
            else if (this.atSubstitution())
                word += this.substitution(depth);
            else {
                word += char;
                this.advance(1);
            }
        }
        return word;
    }
    escaped() {
        const next = this.peek(1);
        this.advance(2);
        if (next === "\n")
            return "";
        return next === "" ? "\\" : next;
    }
    singleQuoted() {
        const closing = this.source.indexOf("'", this.position + 1);
        const end = closing === -1 ? this.source.length : closing;
        const text = this.source.slice(this.position + 1, end);
        this.position = Math.min(end + 1, this.source.length);
        return text;
    }
    ansiQuoted() {
        let text = "";
        this.advance(2);
        while (!this.atEnd()) {
            const char = this.peek();
            if (char === "'") {
                this.advance(1);
                break;
            }
            if (char === "\\") {
                const next = this.peek(1);
                text += ESCAPABLE_IN_ANSI_QUOTES.includes(next) ? next : `\\${next}`;
                this.advance(2);
            }
            else {
                text += char;
                this.advance(1);
            }
        }
        return text;
    }
    doubleQuoted(depth) {
        let text = "";
        this.advance(1);
        while (!this.atEnd()) {
            const char = this.peek();
            if (char === '"') {
                this.advance(1);
                break;
            }
            if (char === "\\")
                text += this.escapedInDoubleQuotes();
            else if (this.atSubstitution())
                text += this.substitution(depth);
            else {
                text += char;
                this.advance(1);
            }
        }
        return text;
    }
    escapedInDoubleQuotes() {
        const next = this.peek(1);
        this.advance(2);
        if (next === "\n")
            return "";
        return next !== "" && ESCAPABLE_IN_DOUBLE_QUOTES.includes(next) ? next : `\\${next}`;
    }
    substitution(depth) {
        const start = this.position;
        const closer = this.peek() === "`" ? "`" : ")";
        this.advance(closer === "`" ? 1 : 2);
        if (depth < NESTING_CAP) {
            const outerHeredocs = this.pendingHeredocs.length;
            this.scanList(depth + 1, closer);
            this.pendingHeredocs.splice(outerHeredocs);
        }
        else {
            this.commands.push({ words: [UNSCANNED_PROGRAM], writes: false });
            if (closer === "`")
                this.skipBackticked();
            else
                this.skipParenthesized();
        }
        return this.source.slice(start, this.position);
    }
    skipBackticked() {
        while (!this.atEnd()) {
            const char = this.peek();
            this.advance(char === "\\" ? 2 : 1);
            if (char === "`")
                return;
        }
    }
    skipParenthesized() {
        const doubleQuoted = [false];
        while (!this.atEnd() && doubleQuoted.length > 0) {
            const char = this.peek();
            const inDoubleQuotes = doubleQuoted.at(-1) === true;
            if (char === "\\") {
                this.advance(2);
            }
            else if (char === "'" && !inDoubleQuotes) {
                this.singleQuoted();
            }
            else if (char === "$" && this.peek(1) === "(") {
                doubleQuoted.push(false);
                this.advance(2);
            }
            else {
                if (char === '"')
                    doubleQuoted[doubleQuoted.length - 1] = !inDoubleQuotes;
                else if (char === "(" && !inDoubleQuotes)
                    doubleQuoted.push(false);
                else if (char === ")" && !inDoubleQuotes)
                    doubleQuoted.pop();
                this.advance(1);
            }
        }
    }
    skipComment() {
        const lineEnd = this.source.indexOf("\n", this.position);
        this.position = lineEnd === -1 ? this.source.length : lineEnd;
    }
    scanHeredocBodies(depth, closer) {
        const heredocs = this.pendingHeredocs;
        this.pendingHeredocs = [];
        for (const heredoc of heredocs) {
            const body = this.heredocBody(heredoc, closer);
            if (heredoc.expandsBody)
                new ShellScanner(body, this.commands).scanExpansions(depth);
        }
    }
    heredocBody(heredoc, closer) {
        const bodyStart = this.position;
        while (!this.atEnd()) {
            const lineStart = this.position;
            const lineEnd = this.source.indexOf("\n", lineStart);
            const end = lineEnd === -1 ? this.source.length : lineEnd;
            const line = this.source.slice(lineStart, end);
            const text = heredoc.stripsTabs ? line.replace(LEADING_TABS, "") : line;
            if (closer !== null && text.startsWith(`${heredoc.delimiter}${closer}`)) {
                this.position = end - text.length + heredoc.delimiter.length;
                return this.source.slice(bodyStart, lineStart);
            }
            this.position = Math.min(end + 1, this.source.length);
            if (text === heredoc.delimiter)
                return this.source.slice(bodyStart, lineStart);
        }
        return this.source.slice(bodyStart);
    }
    atSubstitution() {
        return this.peek() === "`" || (this.peek() === "$" && this.peek(1) === "(");
    }
    atDoubledParenthesis() {
        return this.peek(1) === "(" || this.peek(-1) === "(";
    }
    atLeftShift() {
        return this.source.startsWith(LEFT_SHIFT, this.position);
    }
    atRedirection() {
        return !this.atEnd() && REDIRECTION_STARTS.includes(this.peek());
    }
    atWordEnd(closer) {
        if (this.atEnd())
            return true;
        const char = this.peek();
        return WORD_ENDS.includes(char) || (char === "`" && closer === "`");
    }
    atEnd() {
        return this.position >= this.source.length;
    }
    peek(offset = 0) {
        return this.source.charAt(this.position + offset);
    }
    advance(count) {
        this.position = Math.min(this.position + count, this.source.length);
    }
}
