const fencePattern = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))|$(?![\s\S]))/gm;

/** Start and end offsets of the fenced code blocks in `text`; an unclosed one runs to the end. */
export const findCodeFences = (text: string): Array<{ start: number; end: number }> =>
  Array.from(text.matchAll(fencePattern), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));

/** Applies `transform` to the text around fenced code blocks and leaves the code itself unchanged. */
export const mapOutsideCodeFences = (text: string, transform: (part: string) => string): string => {
  let result = '';
  let cursor = 0;
  for (const { start, end } of findCodeFences(text)) {
    result += transform(text.slice(cursor, start)) + text.slice(start, end);
    cursor = end;
  }
  return result + transform(text.slice(cursor));
};
