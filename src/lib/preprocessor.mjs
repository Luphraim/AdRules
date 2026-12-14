export const TARGET_ENVS = {
  ubo: new Set([
    'ext_ublock',
    'env_chromium',
    'cap_user_stylesheet',
  ]),
  ubol: new Set([
    'ext_ubol',
    'env_chromium',
    'env_mv3',
    'cap_user_stylesheet',
  ]),
  adguard: new Set([
    'adguard',
    'adguard_app_android',
    'env_mobile',
    'cap_html_filtering',
    'cap_user_stylesheet',
  ]),
  lite: new Set([
    'env_mobile',
  ]),
};

function tokenizeExpr(expr) {
  const tokens = [];
  const re = /\s*(?:(&&|\|\||!|\(|\))|([A-Za-z0-9_.:-]+))\s*/g;
  let match;
  while ((match = re.exec(expr)) !== null) {
    tokens.push(match[1] ?? match[2]);
  }
  return tokens;
}

export function evaluateCondition(expr, envSet) {
  const tokens = tokenizeExpr(expr);
  let pos = 0;

  function parseOr() {
    let left = parseAnd();
    while (tokens[pos] === '||') {
      pos += 1;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd() {
    let left = parseUnary();
    while (tokens[pos] === '&&') {
      pos += 1;
      const right = parseUnary();
      left = left && right;
    }
    return left;
  }

  function parseUnary() {
    if (tokens[pos] === '!') {
      pos += 1;
      return !parseUnary();
    }
    if (tokens[pos] === '(') {
      pos += 1;
      const val = parseOr();
      if (tokens[pos] === ')') pos += 1;
      return val;
    }
    const ident = tokens[pos];
    if (!ident) return false;
    pos += 1;
    return envSet.has(ident.toLowerCase());
  }

  return parseOr();
}

export function preprocessLines(text, targetName) {
  const envSet = TARGET_ENVS[targetName] ?? new Set();
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const output = [];
  // stack frame: { parentActive: boolean, branchActive: boolean, anyMatched: boolean }
  const stack = [];

  const isActive = () =>
    stack.length === 0 ? true : stack[stack.length - 1].parentActive && stack[stack.length - 1].branchActive;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('!#if ')) {
      const parentActive = isActive();
      const matched = parentActive ? evaluateCondition(trimmed.slice(5).trim(), envSet) : false;
      stack.push({ parentActive, branchActive: matched, anyMatched: matched });
      continue;
    }
    if (trimmed.startsWith('!#elif ')) {
      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (!top.parentActive || top.anyMatched) {
          top.branchActive = false;
        } else {
          const matched = evaluateCondition(trimmed.slice(7).trim(), envSet);
          top.branchActive = matched;
          if (matched) top.anyMatched = true;
        }
      }
      continue;
    }
    if (trimmed === '!#else') {
      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        top.branchActive = top.parentActive && !top.anyMatched;
        top.anyMatched = true;
      }
      continue;
    }
    if (trimmed === '!#endif') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    if (trimmed.startsWith('!#')) {
      continue;
    }

    if (isActive()) {
      output.push(trimmed);
    }
  }

  return output;
}