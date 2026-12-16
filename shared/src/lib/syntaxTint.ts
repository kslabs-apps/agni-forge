// Lightweight zero-dependency syntax tokenizer for Quick File Preview.
// Produces safe typed spans (no innerHTML / dangerouslySetInnerHTML).

export type TokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "type";

export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS: Record<string, Set<string>> = {
  js: new Set(["import", "export", "from", "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch", "case", "break", "continue", "async", "await", "try", "catch", "finally", "throw", "new", "class", "extends", "interface", "type", "enum", "implements", "public", "private", "readonly", "null", "undefined", "true", "false", "void", "typeof", "as", "in", "of"]),
  rs: new Set(["fn", "let", "mut", "const", "static", "pub", "use", "mod", "struct", "enum", "impl", "trait", "for", "while", "loop", "if", "else", "match", "return", "async", "await", "move", "ref", "where", "unsafe", "extern", "crate", "self", "Self", "super", "true", "false", "in", "as", "type"]),
  py: new Set(["def", "class", "import", "from", "as", "return", "if", "elif", "else", "for", "while", "try", "except", "finally", "with", "yield", "lambda", "pass", "break", "continue", "async", "await", "True", "False", "None", "and", "or", "not", "in", "is"]),
  sh: new Set(["if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac", "function", "local", "export", "return", "exit", "source", "true", "false"]),
  go: new Set(["package", "import", "func", "var", "const", "type", "struct", "interface", "return", "if", "else", "for", "range", "switch", "case", "default", "go", "defer", "chan", "select", "map", "nil", "true", "false"]),
};

function langOf(ext: string): "js" | "rs" | "py" | "sh" | "go" | "json" | "md" | "plain" {
  switch (ext.toLowerCase()) {
    case "ts": case "tsx": case "js": case "jsx": case "mjs": case "cjs": return "js";
    case "rs": return "rs";
    case "py": return "py";
    case "sh": case "bash": case "zsh": case "fish": case "ps1": case "yml": case "yaml": case "toml": return "sh";
    case "go": return "go";
    case "json": case "jsonc": return "json";
    case "md": case "markdown": return "md";
    default: return "plain";
  }
}

/** Tokenizes one line of code into colored spans in linear time. */
export function tokenizeLine(line: string, ext: string): Token[] {
  const lang = langOf(ext);
  if (lang === "plain" || line.length === 0) return [{ kind: "plain", text: line }];
  if (lang === "md") {
    if (/^#{1,6}\s/.test(line)) return [{ kind: "keyword", text: line }];
    if (/^\s*```/.test(line)) return [{ kind: "comment", text: line }];
    return [{ kind: "plain", text: line }];
  }

  const kw = lang === "json" ? null : KEYWORDS[lang];
  const hashComment = lang === "py" || lang === "sh";
  const slashComment = lang === "js" || lang === "rs" || lang === "go" || lang === "json";
  const tokens: Token[] = [];
  let i = 0;

  const push = (kind: TokenKind, text: string) => {
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  while (i < line.length) {
    const ch = line[i];
    if (slashComment && ch === "/" && line[i + 1] === "/") {
      push("comment", line.slice(i));
      break;
    }
    if (hashComment && ch === "#") {
      push("comment", line.slice(i));
      break;
    }
    if (ch === '"' || ch === "'" || (lang === "js" && ch === "`")) {
      const q = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") j += 2;
        else if (line[j] === q) { j++; break; }
        else j++;
      }
      const slice = line.slice(i, j);
      const isJsonKey = lang === "json" && /^\s*:/.test(line.slice(j));
      push(isJsonKey ? "keyword" : "string", slice);
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      let j = i;
      while (j < line.length && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++;
      push("number", line.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_$]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (lang === "json" && (word === "true" || word === "false" || word === "null")) {
        push("keyword", word);
      } else if (kw?.has(word)) {
        push("keyword", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && lang !== "json") {
        push("type", word);
      } else {
        push("plain", word);
      }
      i = j;
      continue;
    }
    push("plain", ch);
    i++;
  }
  return tokens;
}
