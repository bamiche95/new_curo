/**
 * The quote, as a PDF, without a PDF library.
 *
 * The print route already renders the document exactly as a customer receives it, and the machine
 * that sends the email already knows what it looks like. So the PDF is made the way a person makes
 * one: a browser opens the page and prints it. Everything here is the plumbing around that idea.
 *
 * WHY A BROWSER AND NOT A RENDERER
 *
 * The document is React and Tailwind. Reproducing it in a second renderer would be a second
 * document — one more place for the amount to disagree with the quote — and this project adds no
 * dependencies for a job Windows already ships a tool for: Edge (or Chrome, or Chromium) is
 * present on every machine this runs on, and `QUOTE_PDF_BROWSER` names it when it is somewhere
 * unusual.
 *
 * HOW IT IS DRIVEN
 *
 * The browser is started headless with a temporary profile and asked, over the DevTools protocol,
 * to set the sender's own cookies, open the print route and print itself. The cookies are the
 * point: the page is rendered for the person pressing Send, so it is protected by exactly the
 * session that already protects it, and the send never has to weaken it with a bypass token.
 *
 * WHAT CANNOT BE HIDDEN
 *
 * A browser is a separate process, so this is the slowest thing the send does — a second or two —
 * and it can fail for reasons this app does not control (no browser installed, a machine under
 * load, a profile directory it may not write). Every failure comes back as a sentence, and the
 * caller decides: `sendQuoteMailAction` refuses to send rather than sending a quote whose
 * document is missing.
 */
import 'server-only';

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { quotePdfBrowser } from '@/lib/env';

/** How long one PDF may take, start to finish. Long enough for a slow disk, short enough to say so. */
const PDF_TIMEOUT_MS = 30_000;

/** A cookie, exactly as the browser should hold it. */
export type PdfCookie = { name: string; value: string };

export type QuotePdfInput = {
  /** The absolute URL of the quote's print route, on this same installation. */
  url: string;
  /** The signed-in person's cookies, so the page renders as them. */
  cookies: PdfCookie[];
};

export type QuotePdfResult = { ok: true; pdf: Buffer } | { ok: false; error: string };

/* ------------------------------------------------------------------------------------------
 * Finding a browser
 * ------------------------------------------------------------------------------------------ */

/**
 * Where Edge and Chrome put themselves on the platforms this runs on.
 *
 * Checked in order, and only by `existsSync`: a path that is not a Chromium is worse than no path
 * at all, because the failure would arrive as a protocol error rather than as "there is no
 * browser here".
 */
function candidates(): string[] {
  const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = process.env['LOCALAPPDATA'] ?? '';

  return [
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ...(localAppData ? [join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
}

/** The browser to print with, or null. `QUOTE_PDF_BROWSER` is trusted without being checked. */
function findBrowser(): string | null {
  const configured = quotePdfBrowser();
  if (configured) return configured;
  return candidates().find((path) => existsSync(path)) ?? null;
}

/* ------------------------------------------------------------------------------------------
 * Talking to it
 * ------------------------------------------------------------------------------------------ */

/** One message from the browser, as much of the envelope as this file reads. */
type CdpMessage = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
};

/**
 * A DevTools protocol session over one page, which is the whole of what printing needs.
 *
 * `send` resolves with the browser's answer to that one request; `once` waits for an event, which
 * is how a navigation is known to have finished. Only one of each is ever outstanding, so there is
 * no queue and no ordering to get wrong.
 */
class Session {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, (() => void)[]>();
  private lastId = 0;

  constructor(socket: WebSocket) {
    this.socket = socket;

    socket.addEventListener('message', (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;

      if (typeof message.id === 'number') {
        const waiting = this.pending.get(message.id);
        if (!waiting) return;
        this.pending.delete(message.id);
        if (message.error) waiting.reject(new Error(message.error.message ?? 'The browser refused the request.'));
        else waiting.resolve(message.result ?? {});
        return;
      }

      if (!message.method) return;
      const listeners = this.listeners.get(message.method);
      if (!listeners) return;
      this.listeners.delete(message.method);
      for (const listener of listeners) listener();
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Resolves when the browser reports `method`, or rejects once `timeoutMs` has passed. */
  once(method: string, timeoutMs: number): Promise<void> {
    return withTimeout(
      new Promise<void>((resolve) => {
        this.listeners.set(method, [...(this.listeners.get(method) ?? []), resolve]);
      }),
      timeoutMs,
      `The browser did not report ${method}.`
    );
  }

  close(): void {
    this.socket.close();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}

/* ------------------------------------------------------------------------------------------
 * Printing
 * ------------------------------------------------------------------------------------------ */

/** Starts the browser headless on a throwaway profile, and hands back the process. */
function startBrowser(browser: string, profile: string): ChildProcess {
  return spawn(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--hide-scrollbars',
      `--user-data-dir=${profile}`,
      // Port 0: the browser picks a free one and writes it into the profile, which is how two
      // sends at the same time (or a send on a machine already running a browser) never collide.
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  );
}

/** The port the browser chose, read from the profile it was told to use. */
async function devtoolsPort(profile: string): Promise<number> {
  const file = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    try {
      const [first] = (await readFile(file, 'utf8')).split('\n');
      const port = Number((first ?? '').trim());
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Written once, at the end of startup: not there yet, or half-written.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error('The browser did not start.');
}

/** A blank page to print in, and the address to drive it by. */
async function openPage(port: number): Promise<string> {
  const url = `http://127.0.0.1:${port}/json/new?about:blank`;
  // Current Chromium requires PUT for /json/new; older builds answer GET, and one of these works.
  let response = await fetch(url, { method: 'PUT' });
  if (response.status === 405) response = await fetch(url);
  if (!response.ok) throw new Error(`The browser would not open a page (${response.status}).`);

  const target = (await response.json()) as { webSocketDebuggerUrl?: string };
  if (!target.webSocketDebuggerUrl) throw new Error('The browser opened a page without an address.');
  return target.webSocketDebuggerUrl;
}

function connect(socketUrl: string): Promise<Session> {
  return withTimeout(
    new Promise<Session>((resolve, reject) => {
      const socket = new WebSocket(socketUrl);
      socket.addEventListener('open', () => resolve(new Session(socket)), { once: true });
      socket.addEventListener('error', () => reject(new Error('The browser refused the connection.')), {
        once: true,
      });
    }),
    10_000,
    'The browser refused the connection.'
  );
}

/**
 * The quote as a PDF, or the reason it is not.
 *
 * One browser, one profile, one page, one print — then all three are thrown away, whether or not
 * it worked. The profile is a temporary directory because a shared one would remember the last
 * person's cookies, and the last person's cookies are exactly what must not be reused.
 */
export async function renderQuotePdf(input: QuotePdfInput): Promise<QuotePdfResult> {
  const browser = findBrowser();
  if (!browser) {
    return {
      ok: false,
      error:
        'The quote could not be turned into a PDF because no browser was found to print it. ' +
        'Install Microsoft Edge or Google Chrome, or point QUOTE_PDF_BROWSER at the browser.',
    };
  }

  const profile = await mkdtemp(join(tmpdir(), 'curo-quote-'));
  let child: ChildProcess | null = null;
  let session: Session | null = null;

  const print = async (): Promise<QuotePdfResult> => {
    child = startBrowser(browser, profile);

    // A browser that dies mid-print would otherwise be waited on until the timeout, and the
    // sentence that produced ("took too long") would name the wrong thing.
    const exited = new Promise<never>((_, reject) => {
      child?.once('error', (error) => reject(error));
      child?.once('exit', (code) =>
        reject(new Error(`The browser stopped while printing the quote (exit ${code ?? 'unknown'}).`))
      );
    });
    exited.catch(() => undefined);

    const port = await Promise.race([devtoolsPort(profile), exited]);
    const socketUrl = await Promise.race([openPage(port), exited]);
    session = await connect(socketUrl);

    // The sender's own session, set before the page is opened: the print route renders for the
    // person who pressed Send, and for nobody else.
    await session.send('Network.enable');
    const origin = new URL(input.url).origin;
    for (const cookie of input.cookies) {
      await session.send('Network.setCookie', { name: cookie.name, value: cookie.value, url: origin });
    }

    await session.send('Page.enable');
    const loaded = session.once('Page.loadEventFired', 20_000);
    await session.send('Page.navigate', { url: input.url });
    await loaded;

    // Web fonts and images arrive after the load event, and a quote printed without its typeface
    // looks broken in a way that is hard to argue with later.
    await session
      .send('Runtime.evaluate', {
        expression: 'document.fonts.ready.then(() => true)',
        awaitPromise: true,
      })
      .catch(() => undefined);

    const printed = await session.send('Page.printToPDF', {
      printBackground: true,
      preferCSSPageSize: true,
    });
    const data = typeof printed.data === 'string' ? printed.data : '';
    if (data === '') return { ok: false, error: 'The browser printed an empty document.' };

    return { ok: true, pdf: Buffer.from(data, 'base64') };
  };

  try {
    return await withTimeout(print(), PDF_TIMEOUT_MS, 'Printing the quote took too long.');
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await discard(session, child, profile);
  }
}

/**
 * Throws the browser, its socket and its profile away, whatever the print did.
 *
 * A function rather than three lines in the `finally`, because the two variables it closes over
 * are only ever assigned inside `print`: to the compiler they are still `null` at that point, and
 * the check that they are not would be dead code that cannot be written. Taking them as
 * parameters with declared types says what is true — either may be missing when printing never
 * got that far.
 */
async function discard(
  session: Session | null,
  child: ChildProcess | null,
  profile: string
): Promise<void> {
  session?.close();

  if (child && child.exitCode === null) {
    // Wait for the browser to actually be gone before its files are deleted: Windows keeps a
    // terminated process's handles open for a moment, and a profile removed underneath it is a
    // profile that comes back.
    child.kill();
    await Promise.race([once(child, 'exit').catch(() => undefined), delay(2_000)]);
  }

  // Retries, because those handles are also why the first `rm` can report EBUSY on Windows.
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
    () => undefined
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


