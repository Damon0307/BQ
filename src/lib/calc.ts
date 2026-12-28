/**
 * Safe recursive-descent arithmetic evaluator (zero eval/Function) for inline sticky-note calculations.
 * Supports +, -, *, /, %, ^, parentheses, decimals, and CJK operators (×, ÷, （, ）).
 */
export function evaluateMathExpression(raw: string): string | null {
  const normalized = raw
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/，/g, "")
    .replace(/,/g, "")
    .trim();

  if (!normalized || !/^[0-9+\-*/%^().\s]+$/.test(normalized)) {
    return null;
  }

  let idx = 0;

  const skipWs = () => {
    while (idx < normalized.length && /\s/.test(normalized[idx])) idx++;
  };

  const parseExpr = (): number => {
    let left = parseTerm();
    while (true) {
      skipWs();
      const ch = normalized[idx];
      if (ch === "+" || ch === "-") {
        idx++;
        const right = parseTerm();
        left = ch === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parsePower();
    while (true) {
      skipWs();
      const ch = normalized[idx];
      if (ch === "*" || ch === "/" || ch === "%") {
        idx++;
        const right = parsePower();
        if ((ch === "/" || ch === "%") && right === 0) {
          throw new Error("div0");
        }
        left = ch === "*" ? left * right : ch === "/" ? left / right : left % right;
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    let base = parseUnary();
    skipWs();
    if (normalized[idx] === "^") {
      idx++;
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    skipWs();
    if (normalized[idx] === "+") {
      idx++;
      return parseUnary();
    }
    if (normalized[idx] === "-") {
      idx++;
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    skipWs();
    if (normalized[idx] === "(") {
      idx++;
      const val = parseExpr();
      skipWs();
      if (normalized[idx] !== ")") throw new Error("unclosed");
      idx++;
      return val;
    }
    const start = idx;
    let hasDot = false;
    while (idx < normalized.length) {
      const c = normalized[idx];
      if (c >= "0" && c <= "9") {
        idx++;
      } else if (c === "." && !hasDot) {
        hasDot = true;
        idx++;
      } else {
        break;
      }
    }
    if (idx === start) throw new Error("unexpected");
    const num = Number(normalized.slice(start, idx));
    if (!Number.isFinite(num)) throw new Error("nan");
    return num;
  };

  try {
    const result = parseExpr();
    skipWs();
    if (idx !== normalized.length || !Number.isFinite(result)) {
      return null;
    }
    const rounded = Number(result.toFixed(6));
    return String(rounded);
  } catch {
    return null;
  }
}

/**
 * Extracts an inline calculation from a line such as `= (128 * 3 + 45) / 2`
 * or `预算：= 1200 + 350`.
 */
export function extractLineCalculation(
  line: string
): { expr: string; result: string } | null {
  const match = line.match(/(?:^|\s|：|:)=\s*([0-9+\-*/%^().×÷（）\s]+?)(?:\s*=\s*[-0-9.]+)?$/);
  if (!match) return null;
  const expr = match[1].trim();
  // Require at least one operator so plain `= 42` is not redundantly evaluated
  if (!/[+\-*/%^×÷]/.test(expr)) return null;
  const result = evaluateMathExpression(expr);
  if (result === null) return null;
  return { expr, result };
}
