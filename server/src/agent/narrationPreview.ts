/**
 * Display-only preview of a narration that is still streaming as forced tool-call arguments. It decodes the
 * top-level "narration" string from partial JSON and releases whole sentences while the grounding gate accepts
 * the accumulated prefix. Nothing here is authoritative or persisted; the finished response is re-parsed.
 */

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** Incremental scanner for `{"narration": "..."}`; any structure it cannot follow simply ends the preview. */
export function createNarrationArgumentDecoder() {
  let depth = 0;
  let inString = false;
  let escape: string | null = null;
  let role: "key" | "narration" | "other" = "other";
  let expectingKey = false;
  let key = "";
  let text = "";
  let closed = false;
  let broken = false;
  const append = (char: string) => {
    if (role === "key") key += char;
    else if (role === "narration") text += char;
  };
  const read = (char: string) => {
    if (escape !== null) {
      escape += char;
      if (escape[0] === "u") {
        if (escape.length < 5) return;
        if (!/^u[0-9a-fA-F]{4}$/.test(escape)) broken = true;
        else append(String.fromCharCode(Number.parseInt(escape.slice(1), 16)));
      } else if (Object.hasOwn(ESCAPES, escape)) append(ESCAPES[escape]!);
      else broken = true;
      escape = null;
    } else if (inString) {
      if (char === "\\") escape = "";
      else if (char === '"') {
        inString = false;
        if (role === "narration") closed = true;
      } else append(char);
    } else if (char === '"') {
      inString = true;
      if (depth === 1 && expectingKey) {
        role = "key";
        key = "";
      } else role = depth === 1 && key === "narration" && !closed ? "narration" : "other";
    } else if (char === "{" || char === "[") {
      depth += 1;
      expectingKey = depth === 1 && char === "{";
    } else if (char === "}" || char === "]") depth -= 1;
    else if (depth === 1 && char === ":") expectingKey = false;
    else if (depth === 1 && char === ",") {
      expectingKey = true;
      key = "";
    }
  };
  return {
    push(fragment: string): { text: string; closed: boolean } {
      for (let index = 0; index < fragment.length && !broken && !closed; index += 1) read(fragment[index]!);
      return { text, closed };
    },
  };
}

/** A terminator counts only once whitespace follows it, so "3." of "3.5" is never cut. */
const SENTENCE_END = /[.!?…]+["'”’)\]*]*(?=\s)|\n/g;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const PREVIEW_CHARACTER_LIMIT = 8_000;

/**
 * Feeds argument fragments and emits the cumulative preview after each newly finished sentence. The first
 * prefix the gate refuses ends the preview for this attempt.
 */
export function createNarrationPreviewer(accepts: (prefix: string) => boolean, emit: (text: string) => void) {
  const decoder = createNarrationArgumentDecoder();
  let checked = 0;
  let sent = "";
  let stopped = false;
  return {
    push(fragment: string): void {
      if (stopped) return;
      const { text, closed } = decoder.push(fragment);
      const ends: number[] = [];
      SENTENCE_END.lastIndex = checked;
      for (let match = SENTENCE_END.exec(text); match; match = SENTENCE_END.exec(text))
        ends.push(match.index + match[0].length);
      if (closed && text.length > (ends.at(-1) ?? checked)) ends.push(text.length);
      let accepted = sent;
      for (const end of ends) {
        checked = end;
        const prefix = text.slice(0, end).replace(CONTROL_CHARACTERS, "").trim();
        if (!prefix) continue;
        if (prefix.length > PREVIEW_CHARACTER_LIMIT || !accepts(prefix)) {
          stopped = true;
          break;
        }
        accepted = prefix;
      }
      if (accepted !== sent) {
        sent = accepted;
        emit(accepted);
      }
    },
  };
}
