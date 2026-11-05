/**
 * Exchange 2016, as far as this CRM needs it today: a health check.
 *
 * Nothing here sends mail, reads a message body or syncs a folder. The two calls made are
 * the smallest ones that prove a mailbox is reachable and the credentials are right:
 *
 * - `GetFolder` on the Inbox — the mailbox exists, the URL is EWS, the account may open
 *   it, and it reports how many unread items are waiting;
 * - `FindItem` with `MaxEntriesReturned="1"` — the mailbox can actually be queried, which
 *   `GetFolder` alone does not prove on every Exchange configuration.
 *
 * SOAP over `fetch` rather than an EWS library: the alternative is a dependency as large
 * as the rest of this application for two requests, and the envelopes below are the part
 * of EWS that has not changed since 2007.
 *
 * **TLS is never silently disabled.** `verify_tls = 0` cannot be honoured by Node's
 * `fetch`, so a mailbox that asks for it is refused with an explanation instead of being
 * quietly verified — a certificate problem deserves to be seen, not papered over.
 */
import 'server-only';

const EWS_VERSION = 'Exchange2016';
const TIMEOUT_MS = 15_000;

const NAMESPACES = [
  'xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"',
  'xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"',
  'xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"',
].join(' ');

export type EwsCredentials = {
  ewsUrl: string;
  username: string;
  password: string;
  verifyTls: boolean;
};

export type EwsCheckResult =
  | { ok: true; message: string; unreadCount: number | null; itemCount: number | null }
  | { ok: false; message: string };

function envelope(body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope ${NAMESPACES}>
  <soap:Header>
    <t:RequestServerVersion Version="${EWS_VERSION}"/>
  </soap:Header>
  <soap:Body>
${body}
  </soap:Body>
</soap:Envelope>`;
}

const GET_FOLDER = envelope(`    <m:GetFolder>
      <m:FolderShape>
        <t:BaseShape>Default</t:BaseShape>
      </m:FolderShape>
      <m:FolderIds>
        <t:DistinguishedFolderId Id="inbox"/>
      </m:FolderIds>
    </m:GetFolder>`);

const FIND_ONE_ITEM = envelope(`    <m:FindItem Traversal="Shallow">
      <m:ItemShape>
        <t:BaseShape>IdOnly</t:BaseShape>
      </m:ItemShape>
      <m:IndexedPageItemView MaxEntriesReturned="1" Offset="0" BasePoint="Beginning"/>
      <m:ParentFolderIds>
        <t:DistinguishedFolderId Id="inbox"/>
      </m:ParentFolderIds>
    </m:FindItem>`);

/** The first `<Tag>…</Tag>` value in a response, or `null`. */
function tagValue(xml: string, tag: string): string | null {
  const match = xml.match(
    new RegExp(`<[a-zA-Z0-9]*:?${tag}[^>]*>([\\s\\S]*?)</[a-zA-Z0-9]*:?${tag}>`)
  );
  return match ? match[1].trim() : null;
}

/** Every `<ResponseCode>` in a response — `NoError` is the only success value. */
function responseCodes(xml: string): string[] {
  const found: string[] = [];
  const pattern = /<[a-zA-Z0-9]*:?ResponseCode[^>]*>([^<]*)</g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) found.push(match[1].trim());
  return found;
}

/** A SOAP fault or a non-`NoError` code, as a sentence someone can act on. */
function describeEwsFailure(xml: string): string {
  const fault = tagValue(xml, 'faultstring');
  if (fault) return fault.slice(0, 400);

  const codes = responseCodes(xml).filter((code) => code !== 'NoError');
  if (codes.length > 0) {
    const first = codes[0];
    if (first === 'ErrorInvalidUser') return 'Exchange did not accept that username and password.';
    if (first === 'ErrorAccessDenied') return 'That account is not allowed to open this mailbox.';
    if (first === 'ErrorNonExistentMailbox') return 'Exchange says that mailbox does not exist.';
    return `Exchange answered ${first}.`;
  }

  return 'Exchange answered, but not with a result this check understands.';
}

async function post(
  credentials: EwsCredentials,
  body: string
): Promise<{ status: number; text: string }> {
  let response: Response;
  try {
    response = await fetch(credentials.ewsUrl, {
      method: 'POST',
      headers: {
        'content-type': 'text/xml; charset=utf-8',
        // The SOAPAction EWS expects when it is not inferred from the body.
        soapaction: 'http://schemas.microsoft.com/exchange/services/2006/messages/GetFolder',
        authorization: `Basic ${Buffer.from(
          `${credentials.username}:${credentials.password}`,
          'utf8'
        ).toString('base64')}`,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new Error(
      timedOut
        ? `Exchange did not answer within ${TIMEOUT_MS / 1000}s.`
        : 'Could not reach Exchange. Check the URL and that the server allows EWS.'
    );
  }

  return { status: response.status, text: await response.text() };
}

/**
 * Verifies one mailbox.
 *
 * Runs the two requests and folds their outcome into one sentence, because an
 * administrator's question is "does this work?" — not "which of two SOAP calls failed".
 * A wrong URL, a stopped EWS virtual directory and a bad password each produce a
 * different message, which is the whole point of the check.
 */
export async function checkMailbox(credentials: EwsCredentials): Promise<EwsCheckResult> {
  if (!credentials.verifyTls) {
    return {
      ok: false,
      message:
        'TLS verification cannot be switched off by this runtime. Fix the Exchange certificate (or trust its issuer) and turn verification back on.',
    };
  }

  if (!/^https:\/\//i.test(credentials.ewsUrl)) {
    return {
      ok: false,
      message:
        'The EWS URL must start with https:// — Basic authentication over HTTP would expose the password.',
    };
  }

  try {
    const folder = await post(credentials, GET_FOLDER);

    if (folder.status === 401) {
      return { ok: false, message: 'Exchange rejected the username and password (HTTP 401).' };
    }
    if (folder.status === 404) {
      return { ok: false, message: 'That URL is not an EWS endpoint (HTTP 404).' };
    }
    if (folder.status >= 400) {
      return { ok: false, message: `Exchange answered HTTP ${folder.status}.` };
    }

    const codes = responseCodes(folder.text);
    if (codes.length === 0) {
      return {
        ok: false,
        message: 'The URL answered, but not with EWS. Check it is …/EWS/Exchange.asmx.',
      };
    }
    if (codes.some((code) => code !== 'NoError')) {
      return { ok: false, message: describeEwsFailure(folder.text) };
    }

    const item = await post(credentials, FIND_ONE_ITEM);
    if (item.status !== 200 || responseCodes(item.text).some((code) => code !== 'NoError')) {
      return { ok: false, message: describeEwsFailure(item.text) };
    }

    const unreadRaw = tagValue(folder.text, 'UnreadCount');
    const itemsRaw = tagValue(item.text, 'TotalItemsInView');
    const unread = unreadRaw === null ? null : Number(unreadRaw);
    const items = itemsRaw === null ? null : Number(itemsRaw);

    return {
      ok: true,
      message: 'Exchange answered: the Inbox could be opened and queried.',
      unreadCount: unread !== null && Number.isFinite(unread) ? unread : null,
      itemCount: items !== null && Number.isFinite(items) ? items : null,
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'The check could not be completed.',
    };
  }
}

