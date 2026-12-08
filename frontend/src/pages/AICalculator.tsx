import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Calculator,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Delete,
  History,
  Trash2,
  Sparkles,
  Copy,
  Check,
  ShieldAlert,
} from 'lucide-react';
import { getStoredUser } from '../api/client';

interface HistoryItem {
  id: string;
  expression: string;
  result: string;
  spokenText?: string;
  timestamp: string;
}

type AngleMode = 'DEG' | 'RAD';

// ---------------------------------------------------------------------------
// Safe Recursive-Descent Math Evaluator (no eval / Function)
// ---------------------------------------------------------------------------
type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: string }
  | { type: 'fn'; value: string }
  | { type: 'paren'; value: '(' | ')' };

const FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sqrt',
  'log',
  'ln',
  'abs',
  'fact',
]);

function factorial(n: number): number {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 170) {
    throw new Error('Invalid factorial');
  }
  let res = 1;
  for (let i = 2; i <= n; i++) res *= i;
  return res;
}

function tokenize(expr: string): Token[] {
  const cleaned = expr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
    .replace(/√/g, 'sqrt')
    .trim();

  const tokens: Token[] = [];
  let i = 0;

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) {
        if (cleaned[i] === '.') dotCount++;
        if (dotCount > 1) throw new Error('Invalid number');
        numStr += cleaned[i];
        i++;
      }
      const val = parseFloat(numStr);
      if (Number.isNaN(val)) throw new Error('Invalid number');
      // Implicit multiplication e.g. 2pi, 2(3)
      if (
        tokens.length > 0 &&
        (tokens[tokens.length - 1].type === 'num' ||
          (tokens[tokens.length - 1].type === 'paren' && tokens[tokens.length - 1].value === ')'))
      ) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'num', value: val });
      continue;
    }

    if (/[a-zA-Z]/.test(ch)) {
      let ident = '';
      while (i < cleaned.length && /[a-zA-Z]/.test(cleaned[i])) {
        ident += cleaned[i].toLowerCase();
        i++;
      }
      if (ident === 'pi' || ident === 'e') {
        if (
          tokens.length > 0 &&
          (tokens[tokens.length - 1].type === 'num' ||
            (tokens[tokens.length - 1].type === 'paren' && tokens[tokens.length - 1].value === ')'))
        ) {
          tokens.push({ type: 'op', value: '*' });
        }
        tokens.push({ type: 'num', value: ident === 'pi' ? Math.PI : Math.E });
      } else if (FUNCTIONS.has(ident)) {
        if (
          tokens.length > 0 &&
          (tokens[tokens.length - 1].type === 'num' ||
            (tokens[tokens.length - 1].type === 'paren' && tokens[tokens.length - 1].value === ')'))
        ) {
          tokens.push({ type: 'op', value: '*' });
        }
        tokens.push({ type: 'fn', value: ident });
      } else {
        throw new Error(`Unknown identifier: ${ident}`);
      }
      continue;
    }

    if (ch === '(' || ch === ')') {
      if (
        ch === '(' &&
        tokens.length > 0 &&
        (tokens[tokens.length - 1].type === 'num' ||
          (tokens[tokens.length - 1].type === 'paren' && tokens[tokens.length - 1].value === ')'))
      ) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }

    if ('+-*/^%!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    throw new Error(`Unexpected character: ${ch}`);
  }
  return tokens;
}

function evaluateExpression(expr: string, angleMode: AngleMode): number {
  const tokens = tokenize(expr);
  if (tokens.length === 0) throw new Error('Empty expression');

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const toRad = (v: number) => (angleMode === 'DEG' ? (v * Math.PI) / 180 : v);
  const fromRad = (v: number) => (angleMode === 'DEG' ? (v * 180) / Math.PI : v);

  function parseAddSub(): number {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv(): number {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parsePower();
      if (op === '/' && right === 0) throw new Error('Division by zero');
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parsePower(): number {
    let left = parseUnary();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const right = parsePower();
      left = Math.pow(left, right);
    }
    return left;
  }

  function parseUnary(): number {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePostfix();
  }

  function parsePostfix(): number {
    let val = parsePrimary();
    while (peek()?.type === 'op' && (peek().value === '%' || peek().value === '!')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      val = op === '%' ? val / 100 : factorial(val);
    }
    return val;
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error('Unexpected end of expression');

    if (tok.type === 'num') {
      consume();
      return tok.value;
    }

    if (tok.type === 'fn') {
      consume();
      const arg = parsePrimary();
      switch (tok.value) {
        case 'sin':
          return Math.sin(toRad(arg));
        case 'cos':
          return Math.cos(toRad(arg));
        case 'tan':
          return Math.tan(toRad(arg));
        case 'asin':
          return fromRad(Math.asin(arg));
        case 'acos':
          return fromRad(Math.acos(arg));
        case 'atan':
          return fromRad(Math.atan(arg));
        case 'sqrt':
          if (arg < 0) throw new Error('Negative square root');
          return Math.sqrt(arg);
        case 'log':
          if (arg <= 0) throw new Error('Invalid log input');
          return Math.log10(arg);
        case 'ln':
          if (arg <= 0) throw new Error('Invalid ln input');
          return Math.log(arg);
        case 'abs':
          return Math.abs(arg);
        case 'fact':
          return factorial(arg);
        default:
          throw new Error('Unknown function');
      }
    }

    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const val = parseAddSub();
      const closing = peek();
      if (!closing || closing.type !== 'paren' || closing.value !== ')') {
        throw new Error('Mismatched parentheses');
      }
      consume();
      return val;
    }

    throw new Error('Invalid syntax');
  }

  const result = parseAddSub();
  if (pos < tokens.length) throw new Error('Unexpected trailing input');
  if (!Number.isFinite(result)) throw new Error('Result out of range');
  return result;
}

function formatResult(num: number): string {
  const rounded = Math.round(num * 1e12) / 1e12;
  if (Math.abs(rounded) >= 1e14 || (rounded !== 0 && Math.abs(rounded) < 1e-10)) {
    return rounded.toExponential(6);
  }
  return String(rounded);
}

// ---------------------------------------------------------------------------
// Spoken Natural Language -> Math Expression Parser
// ---------------------------------------------------------------------------
const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function wordsToNumbers(text: string): string {
  const tokens = text.split(/[\s-]+/).filter(Boolean);
  const out: string[] = [];
  let current: number | null = null;
  let total = 0;

  const flush = () => {
    if (current !== null) {
      out.push(String(total + current));
      current = null;
      total = 0;
    }
  };

  for (const w of tokens) {
    if (w in WORD_NUMBERS) {
      current = (current ?? 0) + WORD_NUMBERS[w];
    } else if (w === 'hundred') {
      current = (current ?? 1) * 100;
    } else if (w === 'thousand') {
      total += (current ?? 1) * 1000;
      current = 0;
    } else if (w === 'million') {
      total += (current ?? 1) * 1000000;
      current = 0;
    } else {
      flush();
      out.push(w);
    }
  }
  flush();
  return out.join(' ');
}

function parseSpokenMath(transcript: string): { action: 'clear' | 'eval'; expression: string } {
  let s = transcript.toLowerCase().trim();

  if (/\b(clear|reset|start over)\b/.test(s)) {
    return { action: 'clear', expression: '' };
  }

  s = s
    .replace(/^(what is|calculate|compute|hey ai|ai calculator|solve|find)\s+/i, '')
    .replace(/\b(equals|equal to|is equal to)\b/g, '')
    .replace(/\bpoint\b/g, '.')
    .replace(/\bpercent of\b/g, '% *')
    .replace(/\bpercent\b/g, '%')
    .replace(/\bsquare root of\b/g, 'sqrt(')
    .replace(/\bto the power of\b/g, '^')
    .replace(/\braised to\b/g, '^')
    .replace(/\bsquared\b/g, '^2')
    .replace(/\bcubed\b/g, '^3')
    .replace(/\bdivided by\b/g, '/')
    .replace(/\bover\b/g, '/')
    .replace(/\bmultiplied by\b/g, '*')
    .replace(/\btimes\b/g, '*')
    .replace(/\binto\b/g, '*')
    .replace(/\bplus\b/g, '+')
    .replace(/\badd\b/g, '+')
    .replace(/\bminus\b/g, '-')
    .replace(/\bsubtract\b/g, '-')
    .replace(/\bsine of\b|\bsin of\b|\bsine\b/g, 'sin(')
    .replace(/\bcosine of\b|\bcos of\b|\bcosine\b/g, 'cos(')
    .replace(/\btangent of\b|\btan of\b|\btangent\b/g, 'tan(')
    .replace(/\blog of\b/g, 'log(')
    .replace(/\bopen bracket\b|\bopen parenthesis\b/g, '(')
    .replace(/\bclose bracket\b|\bclose parenthesis\b/g, ')')
    .replace(/\bpi\b/g, 'pi');

  s = wordsToNumbers(s).replace(/\s+/g, '');

  // Auto-close any unclosed parentheses opened by spoken functions like sqrt(144
  const openCount = (s.match(/\(/g) || []).length;
  const closeCount = (s.match(/\)/g) || []).length;
  if (openCount > closeCount) {
    s += ')'.repeat(openCount - closeCount);
  }

  return { action: 'eval', expression: s };
}

export const AICalculator: React.FC = () => {
  const currentUser = getStoredUser();

  const [expression, setExpression] = useState<string>('');
  const [result, setResult] = useState<string>('0');
  const [error, setError] = useState<string>('');
  const [isScientific, setIsScientific] = useState<boolean>(true);
  const [angleMode, setAngleMode] = useState<AngleMode>('DEG');
  const [memory, setMemory] = useState<number>(0);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [copied, setCopied] = useState<boolean>(false);

  // Voice states
  const [isListening, setIsListening] = useState<boolean>(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(true);
  const [transcript, setTranscript] = useState<string>('');
  const [voiceStatus, setVoiceStatus] = useState<string>('');
  const [activeVoiceOp, setActiveVoiceOp] = useState<'+' | '-' | '*' | '/' | null>(null);
  const recognitionRef = useRef<any>(null);
  const activeVoiceOpRef = useRef<'+' | '-' | '*' | '/' | null>(null);
  const runningValueRef = useRef<number>(0);
  const runningExprRef = useRef<string>('');
  const manualStopRef = useRef<boolean>(false);

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  // Defense-in-depth Super Admin check
  if (currentUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="p-8 max-w-lg mx-auto text-center space-y-3">
        <ShieldAlert className="w-10 h-10 text-rose-500 mx-auto" />
        <h2 className="text-base font-bold text-slate-900">Super Admin Access Required</h2>
        <p className="text-xs text-slate-500">
          AI Calculator is restricted exclusively to Super Admin accounts.
        </p>
      </div>
    );
  }

  const speakText = useCallback(
    (text: string) => {
      if (!voiceEnabled || !ttsSupported) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.02;
        utter.pitch = 1.0;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore TTS playback errors
      }
    },
    [voiceEnabled, ttsSupported]
  );

  const runEvaluation = useCallback(
    (exprToEval: string, spoken?: string) => {
      const trimmed = exprToEval.trim();
      if (!trimmed) return;
      try {
        const val = evaluateExpression(trimmed, angleMode);
        const formatted = formatResult(val);
        setResult(formatted);
        setError('');
        setHistory((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            expression: trimmed,
            result: formatted,
            spokenText: spoken,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
          ...prev.slice(0, 29),
        ]);
        speakText(`Result is ${formatted}`);
      } catch (err: any) {
        const msg = err?.message || 'Invalid expression';
        setError(msg);
        speakText(msg);
      }
    },
    [angleMode, speakText]
  );

  const appendValue = useCallback((val: string) => {
    setError('');
    setExpression((prev) => prev + val);
  }, []);

  const handleClear = useCallback(() => {
    setExpression('');
    setResult('0');
    setError('');
    setTranscript('');
    setActiveVoiceOp(null);
    activeVoiceOpRef.current = null;
    runningValueRef.current = 0;
    runningExprRef.current = '';
  }, []);

  const handleBackspace = useCallback(() => {
    setError('');
    setExpression((prev) => prev.slice(0, -1));
  }, []);

  const handleToggleSign = () => {
    if (!expression) {
      if (result !== '0') setExpression(result.startsWith('-') ? result.slice(1) : `-${result}`);
      return;
    }
    setExpression((prev) => (prev.startsWith('-') ? prev.slice(1) : `-(${prev})`));
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (/^[0-9.()+\-*/^%]$/.test(e.key)) {
        e.preventDefault();
        appendValue(e.key);
      } else if (e.key === 'Enter' || e.key === '=') {
        e.preventDefault();
        runEvaluation(expression);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleClear();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [appendValue, expression, handleBackspace, handleClear, runEvaluation]);

  // Cleanup recognition on unmount
  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const setVoiceOp = useCallback((op: '+' | '-' | '*' | '/' | null) => {
    setActiveVoiceOp(op);
    activeVoiceOpRef.current = op;
  }, []);

  const applyVoiceNumber = useCallback(
    (numVal: number, op: '+' | '-' | '*' | '/') => {
      let next = runningValueRef.current;
      if (op === '+') next = next + numVal;
      else if (op === '-') next = next - numVal;
      else if (op === '*') next = next * numVal;
      else if (op === '/') {
        if (numVal === 0) {
          setError('Division by zero');
          speakText('Cannot divide by zero');
          return;
        }
        next = next / numVal;
      }

      const prevExpr = runningExprRef.current || String(formatResult(runningValueRef.current));
      const newExpr = `${prevExpr} ${op} ${formatResult(numVal)}`;
      runningValueRef.current = next;
      runningExprRef.current = newExpr;

      const formatted = formatResult(next);
      setExpression(newExpr);
      setResult(formatted);
      setError('');
      setVoiceStatus(`Running total: ${formatted} (say next number or "end")`);
      speakText(formatted);
    },
    [speakText]
  );

  const handleVoiceFinalTranscript = useCallback(
    (rawText: string) => {
      const lower = rawText.toLowerCase().trim();
      if (!lower) return;

      // 1. Clear / Reset
      if (/\b(clear|reset|start over)\b/.test(lower)) {
        handleClear();
        setVoiceStatus('Cleared by voice command');
        speakText('Cleared');
        return;
      }

      // 2. End / Finish / Total / Stop
      if (/\b(end|stop|stop listening|finish|done|total)\b/.test(lower)) {
        const finalVal = formatResult(runningValueRef.current);
        const finalExpr = runningExprRef.current;
        if (finalExpr) {
          setHistory((prev) => [
            {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              expression: finalExpr,
              result: finalVal,
              spokenText: rawText,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            },
            ...prev.slice(0, 29),
          ]);
        }
        setVoiceOp(null);
        setVoiceStatus(`Final total: ${finalVal}`);
        speakText(`Total is ${finalVal}`);

        if (/\b(end|stop|stop listening|finish)\b/.test(lower) && recognitionRef.current) {
          manualStopRef.current = true;
          try {
            recognitionRef.current.stop();
          } catch {
            // ignore
          }
          setIsListening(false);
        }
        return;
      }

      // 3. Detect operation mode switch ("add", "subtract", "multiply", "divide")
      const opMatch = lower.match(
        /^(?:(?:ok|okay|please|start|let's|lets|hey)\s+)?(add|adding|addition|add mode|ad|had|plus|subtract|subtracting|subtraction|minus|multiply|multiplying|times|divide|dividing)\b(.*)$/i
      );
      if (opMatch) {
        const kw = opMatch[1].toLowerCase();
        const rest = (opMatch[2] || '').trim();
        const op: '+' | '-' | '*' | '/' =
          kw.startsWith('add') || kw === 'ad' || kw === 'had' || kw === 'plus'
            ? '+'
            : kw.startsWith('sub') || kw === 'minus'
            ? '-'
            : kw.startsWith('mul') || kw === 'times'
            ? '*'
            : '/';

        // Initialize running value from current display if starting fresh
        if (!runningExprRef.current) {
          const seed = parseFloat(result);
          runningValueRef.current = Number.isFinite(seed) ? seed : 0;
          runningExprRef.current = formatResult(runningValueRef.current);
        }
        setVoiceOp(op);

        const opName = op === '+' ? 'Add' : op === '-' ? 'Subtract' : op === '*' ? 'Multiply' : 'Divide';
        if (rest) {
          const normalizedRest = wordsToNumbers(rest.replace(/\bpoint\b/g, '.'));
          const nums = normalizedRest.match(/-?\d+(?:\.\d+)?/g);
          if (nums && nums.length > 0) {
            for (const n of nums) {
              applyVoiceNumber(parseFloat(n), op);
            }
            return;
          }
        }
        setVoiceStatus(`${opName} mode active — keep speaking numbers, say "end" when done`);
        speakText(`${opName} mode`);
        return;
      }

      // 4. If an active voice op is set (+, -, *, /), apply any spoken numbers to the running total
      if (activeVoiceOpRef.current) {
        const normalized = wordsToNumbers(lower.replace(/\bpoint\b/g, '.'));
        const nums = normalized.match(/-?\d+(?:\.\d+)?/g);
        const hasOtherOps = /[*/^()]|\bsqrt\b|\bsin\b|\bcos\b|\btan\b|\blog\b/.test(normalized);
        if (nums && nums.length > 0 && !hasOtherOps) {
          for (const n of nums) {
            applyVoiceNumber(parseFloat(n), activeVoiceOpRef.current);
          }
          return;
        }
      }

      // 5. Fallback: evaluate full spoken math expression
      const parsed = parseSpokenMath(rawText);
      if (parsed.expression) {
        setExpression(parsed.expression);
        setVoiceStatus(`Parsed: ${parsed.expression}`);
        try {
          const val = evaluateExpression(parsed.expression, angleMode);
          runningValueRef.current = val;
          runningExprRef.current = parsed.expression;
        } catch {
          // handled inside runEvaluation
        }
        runEvaluation(parsed.expression, rawText);
      }
    },
    [angleMode, applyVoiceNumber, handleClear, result, runEvaluation, setVoiceOp, speakText]
  );

  const handleVoiceFinalTranscriptRef = useRef(handleVoiceFinalTranscript);
  useEffect(() => {
    handleVoiceFinalTranscriptRef.current = handleVoiceFinalTranscript;
  }, [handleVoiceFinalTranscript]);

  const spawnRecognition = useCallback(() => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec || manualStopRef.current) return;

    const recognition = new SpeechRec();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = true;

    recognition.onstart = () => {
      setIsListening(true);
      const op = activeVoiceOpRef.current;
      if (op) {
        const opName = op === '+' ? 'Add' : op === '-' ? 'Subtract' : op === '*' ? 'Multiply' : 'Divide';
        setVoiceStatus(`${opName} mode active — keep speaking numbers, say "end" to finish.`);
      } else {
        setVoiceStatus('Continuous voice active — say "add" (or click Add +) then speak numbers, say "end" to finish.');
      }
    };

    recognition.onresult = (event: any) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalText += piece;
        } else {
          interim += piece;
        }
      }
      setTranscript(finalText || interim);

      if (finalText) {
        handleVoiceFinalTranscriptRef.current(finalText);
      }
    };

    recognition.onerror = (event: any) => {
      if ((event.error === 'no-speech' || event.error === 'aborted') && !manualStopRef.current) {
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        manualStopRef.current = true;
        setIsListening(false);
      }
      setVoiceStatus(`Voice error: ${event.error || 'Could not capture audio'}`);
    };

    recognition.onend = () => {
      if (!manualStopRef.current && recognitionRef.current === recognition) {
        setTimeout(() => {
          if (!manualStopRef.current && recognitionRef.current === recognition) {
            spawnRecognition();
          }
        }, 120);
        return;
      }
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setIsListening(false);
    }
  }, []);

  const startVoiceSession = (initialOp?: '+' | '-' | '*' | '/' | null) => {
    if (!speechSupported) {
      setVoiceStatus('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }

    if (initialOp !== undefined) {
      setVoiceOp(initialOp);
      if (initialOp && !runningExprRef.current) {
        const seed = parseFloat(result);
        runningValueRef.current = Number.isFinite(seed) ? seed : 0;
        runningExprRef.current = formatResult(runningValueRef.current);
      }
    }

    if (isListening && recognitionRef.current) {
      return;
    }

    const seed = parseFloat(result);
    runningValueRef.current = Number.isFinite(seed) ? seed : 0;
    runningExprRef.current = expression || (runningValueRef.current !== 0 ? formatResult(runningValueRef.current) : '');
    manualStopRef.current = false;
    spawnRecognition();
  };

  const toggleVoiceInput = () => {
    if (isListening && recognitionRef.current) {
      manualStopRef.current = true;
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }
    startVoiceSession();
  };

  const handleCopyResult = () => {
    navigator.clipboard.writeText(result);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const currentNumericValue = (): number => {
    const num = parseFloat(result);
    return Number.isFinite(num) ? num : 0;
  };

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 to-indigo-600 text-white flex items-center justify-center shadow-sm">
            <Calculator className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold text-slate-900">AI Calculator</h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
                <Sparkles className="w-3 h-3" /> Voice Enabled
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Standard &amp; scientific calculator with natural-language voice commands and spoken results (Super Admin only).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsScientific((v) => !v)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
              isScientific
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            {isScientific ? 'Scientific Mode' : 'Standard Mode'}
          </button>

          <button
            type="button"
            onClick={() => setAngleMode((m) => (m === 'DEG' ? 'RAD' : 'DEG'))}
            className="px-3 py-1.5 rounded-lg text-xs font-mono font-bold bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100"
          >
            {angleMode}
          </button>

          <button
            type="button"
            onClick={() => setVoiceEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
              voiceEnabled
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-slate-50 text-slate-500 border-slate-200'
            }`}
            title="Toggle spoken result audio"
          >
            {voiceEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{voiceEnabled ? 'Voice Out On' : 'Voice Out Off'}</span>
          </button>
        </div>
      </div>

      {/* Main Grid: Calculator + History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Calculator Card */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 shadow-xs p-4 space-y-3">
          {/* Display & Voice Bar */}
          <div className="bg-slate-900 text-white rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <div className="flex items-center gap-2">
                <span className="font-mono">{angleMode}</span>
                {memory !== 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-purple-600/30 text-purple-200 font-mono">
                    M: {formatResult(memory)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => speakText(`Result is ${result}`)}
                  className="p-1 rounded hover:bg-slate-800 text-slate-300"
                  title="Speak current result"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCopyResult}
                  className="p-1 rounded hover:bg-slate-800 text-slate-300"
                  title="Copy result"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <input
              type="text"
              value={expression}
              onChange={(e) => {
                setError('');
                setExpression(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  runEvaluation(expression);
                }
              }}
              placeholder="Enter expression or use voice..."
              className="w-full bg-transparent text-right text-sm font-mono text-slate-300 focus:outline-none placeholder:text-slate-600"
            />

            <div className="text-right text-3xl font-bold font-mono tracking-tight truncate">
              {error ? <span className="text-rose-400 text-lg">{error}</span> : result}
            </div>
          </div>

          {/* Voice Control Strip */}
          <div className="flex flex-col gap-2 p-2.5 rounded-xl bg-purple-50/70 border border-purple-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold shadow-xs transition shrink-0 ${
                    isListening
                      ? 'bg-rose-600 text-white animate-pulse hover:bg-rose-700'
                      : 'bg-purple-600 text-white hover:bg-purple-700'
                  }`}
                >
                  {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  <span>{isListening ? 'Stop Listening' : 'Speak Calculation'}</span>
                </button>
                <div className="text-xs text-slate-600 truncate">
                  {transcript ? (
                    <span>
                      Heard: <strong className="text-slate-900">"{transcript}"</strong>
                      {voiceStatus ? <span className="ml-2 text-purple-700">({voiceStatus})</span> : null}
                    </span>
                  ) : (
                    <span>{voiceStatus || 'Click "Voice Add (+)" or say "addition", then keep speaking numbers, say "end" to finish.'}</span>
                  )}
                </div>
              </div>
              {activeVoiceOp && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-purple-600 text-white font-mono">
                    Mode: {activeVoiceOp === '+' ? 'ADD (+)' : activeVoiceOp === '-' ? 'SUB (−)' : activeVoiceOp === '*' ? 'MUL (×)' : 'DIV (÷)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setVoiceOp(null)}
                    className="px-2 py-1 rounded-md text-[11px] font-semibold bg-white border border-purple-200 text-purple-700 hover:bg-purple-100"
                  >
                    End Mode
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-purple-200/70">
              <span className="text-[11px] font-semibold text-purple-900 mr-1">Continuous Voice Mode:</span>
              {(
                [
                  { op: '+', label: 'Voice Add (+)' },
                  { op: '-', label: 'Voice Sub (−)' },
                  { op: '*', label: 'Voice Mul (×)' },
                  { op: '/', label: 'Voice Div (÷)' },
                ] as const
              ).map((item) => (
                <button
                  key={item.op}
                  type="button"
                  onClick={() => startVoiceSession(item.op)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition ${
                    activeVoiceOp === item.op && isListening
                      ? 'bg-purple-600 text-white border-purple-600'
                      : 'bg-white text-purple-800 border-purple-200 hover:bg-purple-100'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Memory Row */}
          <div className="grid grid-cols-4 gap-2">
            {[
              { label: 'MC', onClick: () => setMemory(0) },
              { label: 'MR', onClick: () => appendValue(formatResult(memory)) },
              { label: 'M+', onClick: () => setMemory((m) => m + currentNumericValue()) },
              { label: 'M-', onClick: () => setMemory((m) => m - currentNumericValue()) },
            ].map((btn) => (
              <button
                key={btn.label}
                type="button"
                onClick={btn.onClick}
                className="py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 transition"
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Scientific Keys */}
          {isScientific && (
            <div className="grid grid-cols-5 gap-2">
              {[
                { label: 'sin', val: 'sin(' },
                { label: 'cos', val: 'cos(' },
                { label: 'tan', val: 'tan(' },
                { label: 'log', val: 'log(' },
                { label: 'ln', val: 'ln(' },
                { label: '√', val: 'sqrt(' },
                { label: 'x²', val: '^2' },
                { label: 'xʸ', val: '^' },
                { label: 'π', val: 'pi' },
                { label: 'e', val: 'e' },
                { label: '(', val: '(' },
                { label: ')', val: ')' },
                { label: 'n!', val: '!' },
                { label: '|x|', val: 'abs(' },
                { label: '1/x', val: '1/(' },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={() => appendValue(btn.val)}
                  className="py-2 rounded-lg text-xs font-semibold font-mono bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800 border border-indigo-100 transition"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          )}

          {/* Standard Keypad */}
          <div className="grid grid-cols-4 gap-2">
            <button
              type="button"
              onClick={handleClear}
              className="py-3 rounded-xl text-sm font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition"
            >
              C
            </button>
            <button
              type="button"
              onClick={handleBackspace}
              className="py-3 rounded-xl text-sm font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center transition"
              title="Backspace"
            >
              <Delete className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => appendValue('%')}
              className="py-3 rounded-xl text-sm font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 transition"
            >
              %
            </button>
            <button
              type="button"
              onClick={() => appendValue('/')}
              className="py-3 rounded-xl text-base font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 transition"
            >
              ÷
            </button>

            {['7', '8', '9'].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => appendValue(n)}
                className="py-3 rounded-xl text-base font-bold bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200 transition"
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              onClick={() => appendValue('*')}
              className="py-3 rounded-xl text-base font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 transition"
            >
              ×
            </button>

            {['4', '5', '6'].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => appendValue(n)}
                className="py-3 rounded-xl text-base font-bold bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200 transition"
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              onClick={() => appendValue('-')}
              className="py-3 rounded-xl text-base font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 transition"
            >
              −
            </button>

            {['1', '2', '3'].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => appendValue(n)}
                className="py-3 rounded-xl text-base font-bold bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200 transition"
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              onClick={() => appendValue('+')}
              className="py-3 rounded-xl text-base font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 transition"
            >
              +
            </button>

            <button
              type="button"
              onClick={handleToggleSign}
              className="py-3 rounded-xl text-sm font-bold bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 transition"
            >
              ±
            </button>
            <button
              type="button"
              onClick={() => appendValue('0')}
              className="py-3 rounded-xl text-base font-bold bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200 transition"
            >
              0
            </button>
            <button
              type="button"
              onClick={() => appendValue('.')}
              className="py-3 rounded-xl text-base font-bold bg-slate-50 hover:bg-slate-100 text-slate-900 border border-slate-200 transition"
            >
              .
            </button>
            <button
              type="button"
              onClick={() => runEvaluation(expression)}
              className="py-3 rounded-xl text-base font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-sm transition"
            >
              =
            </button>
          </div>
        </div>

        {/* History Panel */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col">
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-purple-600" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">History</h2>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => setHistory([])}
                className="text-[11px] text-rose-600 hover:text-rose-700 inline-flex items-center gap-1 font-medium"
              >
                <Trash2 className="w-3 h-3" /> Clear
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto mt-2 space-y-2 max-h-[440px]">
            {history.length === 0 ? (
              <div className="text-center py-10 text-xs text-slate-400">
                Calculations will appear here. Click any item to reuse it.
              </div>
            ) : (
              history.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setExpression(item.expression);
                    setResult(item.result);
                    setError('');
                  }}
                  className="p-2.5 rounded-lg border border-slate-100 hover:border-purple-200 hover:bg-purple-50/40 cursor-pointer transition space-y-1"
                >
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>{item.timestamp}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        speakText(`${item.expression} equals ${item.result}`);
                      }}
                      className="p-0.5 hover:text-purple-600"
                      title="Speak this calculation"
                    >
                      <Volume2 className="w-3 h-3" />
                    </button>
                  </div>
                  {item.spokenText && (
                    <div className="text-[10px] text-purple-700 italic truncate">
                      "{item.spokenText}"
                    </div>
                  )}
                  <div className="text-xs font-mono text-slate-600 truncate">{item.expression}</div>
                  <div className="text-sm font-bold font-mono text-slate-900">= {item.result}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
