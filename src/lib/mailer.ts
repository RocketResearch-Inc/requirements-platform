/**
 * Zero-dependency transactional email sender for GetReqs email verification & password resets.
 *
 * Supports two production-ready backends (no extra npm packages):
 * 1. Compair Cloud SMTP precedent: `EMAIL_HOST`, `EMAIL_PORT` (default 587, STARTTLS),
 *    `EMAIL_USER`, `EMAIL_PW`, `EMAIL_FROM` (defaults to `EMAIL_USER`).
 * 2. Resend HTTPS API: `RESEND_API_KEY`, `EMAIL_FROM`.
 *
 * Security invariants:
 * - Rejects CR/LF characters in addresses and subjects to prevent SMTP header injection.
 * - Fails closed when unconfigured; never logs verification/reset links or credentials.
 */

import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";

export interface TransactionalEmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface TransactionalMailer {
  send(message: TransactionalEmailMessage): Promise<void>;
}

function sanitizeHeaderValue(value: string, label: string): string {
  const cleaned = value.trim();
  if (!cleaned || /[\r\n\0]/.test(cleaned)) {
    throw new Error(`Invalid ${label} header value.`);
  }
  return cleaned;
}

function extractAddress(raw: string): string {
  const match = raw.match(/<([^<>\s]+)>/);
  const addr = (match ? match[1] : raw).trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr)) {
    throw new Error("Invalid email address.");
  }
  return addr;
}

function dotStuffBody(body: string): string {
  return body
    .replace(/\r?\n/g, "\r\n")
    .replace(/(^|\r\n)\./g, "$1..");
}

export function resolveEhloDomain(
  fromAddr: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env.EMAIL_EHLO_DOMAIN?.trim().toLowerCase();
  const fromDomain = fromAddr.split("@")[1]?.trim().toLowerCase();
  let appHost: string | undefined;
  const rawAppUrl = env.APP_URL?.trim();
  if (rawAppUrl) {
    try {
      appHost = new URL(rawAppUrl).hostname.toLowerCase();
    } catch {
      appHost = undefined;
    }
  }
  const candidates = [explicit, fromDomain, appHost];
  for (const candidate of candidates) {
    if (
      candidate &&
      candidate.includes(".") &&
      !candidate.endsWith(".local") &&
      !candidate.endsWith(".localhost") &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(candidate)
    ) {
      return candidate;
    }
  }
  return "localhost.localdomain";
}

export function buildMimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  boundary: string;
  messageIdDomain?: string;
  replyTo?: string;
  date?: Date;
}): string {
  const domain = params.messageIdDomain ?? resolveEhloDomain(extractAddress(params.from));
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const headers = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    ...(params.replyTo ? [`Reply-To: ${params.replyTo}`] : []),
    `Subject: ${params.subject}`,
    `Date: ${(params.date ?? new Date()).toUTCString()}`,
    `Message-ID: ${messageId}`,
    "Auto-Submitted: auto-generated",
    "X-Auto-Response-Suppress: OOF, AutoReply",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${params.boundary}"`,
  ].join("\r\n");

  const body = [
    `--${params.boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    params.text,
    `--${params.boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    params.html,
    `--${params.boundary}--`,
    "",
  ].join("\r\n");

  return `${headers}\r\n\r\n${dotStuffBody(body)}`;
}

async function sendViaStarttlsSmtp(params: {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
  replyTo?: string;
  ehloDomain?: string;
  message: TransactionalEmailMessage;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs = params.timeoutMs ?? 15_000;
  const fromHeader = sanitizeHeaderValue(params.from, "From");
  const toHeader = sanitizeHeaderValue(params.message.to, "To");
  const subjectHeader = sanitizeHeaderValue(params.message.subject, "Subject");
  const replyToHeader = params.replyTo ? sanitizeHeaderValue(params.replyTo, "Reply-To") : undefined;
  const fromAddr = extractAddress(fromHeader);
  const toAddr = extractAddress(toHeader);
  if (replyToHeader) extractAddress(replyToHeader);
  const ehloDomain = params.ehloDomain ?? resolveEhloDomain(fromAddr);

  let socket: net.Socket | tls.TLSSocket = net.createConnection({
    host: params.host,
    port: params.port,
  });
  socket.setTimeout(timeoutMs);

  let buffer = "";
  let pendingResolve: ((line: string) => void) | null = null;
  let pendingReject: ((err: Error) => void) | null = null;
  const responseQueue: string[] = [];

  const attachListeners = (sock: net.Socket | tls.TLSSocket) => {
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        // Multi-line SMTP replies have '-' at index 3; wait for final ' ' line.
        if (line.length >= 4 && line[3] === "-") continue;
        if (pendingResolve) {
          const resolve = pendingResolve;
          pendingResolve = null;
          pendingReject = null;
          resolve(line);
        } else {
          responseQueue.push(line);
        }
      }
    });
    sock.on("timeout", () => {
      const err = new Error("SMTP connection timed out.");
      sock.destroy(err);
      if (pendingReject) {
        const reject = pendingReject;
        pendingResolve = null;
        pendingReject = null;
        reject(err);
      }
    });
    sock.on("error", (err) => {
      if (pendingReject) {
        const reject = pendingReject;
        pendingResolve = null;
        pendingReject = null;
        reject(err);
      }
    });
  };

  const readReply = (expectedPrefix: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const handle = (line: string) => {
        if (!line.startsWith(expectedPrefix)) {
          reject(new Error(`SMTP server rejected step (expected ${expectedPrefix}, got ${line.slice(0, 3)}).`));
          return;
        }
        resolve(line);
      };
      if (responseQueue.length > 0) {
        handle(responseQueue.shift()!);
      } else {
        pendingResolve = handle;
        pendingReject = reject;
      }
    });

  const command = async (cmd: string, expectedPrefix: string): Promise<string> => {
    socket.write(`${cmd}\r\n`);
    return readReply(expectedPrefix);
  };

  try {
    attachListeners(socket);
    await readReply("220");
    await command(`EHLO ${ehloDomain}`, "250");
    await command("STARTTLS", "220");

    // Upgrade socket to verified TLS before sending credentials.
    socket.removeAllListeners("data");
    socket.removeAllListeners("timeout");
    socket.removeAllListeners("error");
    const tlsSocket = tls.connect({
      socket,
      servername: params.host,
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
    });
    tlsSocket.setTimeout(timeoutMs);
    await new Promise<void>((resolve, reject) => {
      tlsSocket.once("secureConnect", () => resolve());
      tlsSocket.once("error", reject);
    });
    socket = tlsSocket;
    attachListeners(socket);

    await command(`EHLO ${ehloDomain}`, "250");
    const authPayload = Buffer.from(`\0${params.username}\0${params.password}`, "utf8").toString("base64");
    await command(`AUTH PLAIN ${authPayload}`, "235");
    await command(`MAIL FROM:<${fromAddr}>`, "250");
    await command(`RCPT TO:<${toAddr}>`, "250");
    await command("DATA", "354");

    const mime = buildMimeMessage({
      from: fromHeader,
      to: toHeader,
      replyTo: replyToHeader,
      subject: subjectHeader,
      text: params.message.text,
      html: params.message.html,
      boundary: `getreqs_${Date.now().toString(36)}`,
      messageIdDomain: ehloDomain,
    });
    socket.write(`${mime}\r\n.\r\n`);
    await readReply("250");
    await command("QUIT", "221").catch(() => undefined);
  } finally {
    socket.destroy();
  }
}

export function createConfiguredMailer(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): TransactionalMailer | null {
  const resendKey = env.RESEND_API_KEY?.trim() ?? "";
  const emailFrom = env.EMAIL_FROM?.trim() ?? env.EMAIL_USER?.trim() ?? "";
  const replyTo = env.EMAIL_REPLY_TO?.trim() || undefined;

  if (resendKey && emailFrom) {
    return {
      async send(message) {
        const from = sanitizeHeaderValue(emailFrom, "From");
        const to = sanitizeHeaderValue(message.to, "To");
        const subject = sanitizeHeaderValue(message.subject, "Subject");
        const replyToHeader = replyTo ? sanitizeHeaderValue(replyTo, "Reply-To") : undefined;
        if (replyToHeader) extractAddress(replyToHeader);
        const res = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from,
            to: [to],
            ...(replyToHeader ? { reply_to: replyToHeader } : {}),
            subject,
            text: message.text,
            html: message.html,
            headers: {
              "Auto-Submitted": "auto-generated",
              "X-Auto-Response-Suppress": "OOF, AutoReply",
            },
          }),
        });
        if (!res.ok) {
          throw new Error(`Transactional email provider returned HTTP ${res.status}.`);
        }
      },
    };
  }

  const host = env.EMAIL_HOST?.trim() ?? "";
  const user = env.EMAIL_USER?.trim() ?? "";
  const pass = env.EMAIL_PW?.trim() ?? "";
  const rawPort = env.EMAIL_PORT?.trim() ?? "587";
  const port = Number.parseInt(rawPort, 10);

  if (host && user && pass && emailFrom && Number.isInteger(port) && port > 0 && port <= 65535) {
    return {
      async send(message) {
        const ehloDomain = resolveEhloDomain(extractAddress(emailFrom), env);
        await sendViaStarttlsSmtp({
          host,
          port,
          username: user,
          password: pass,
          from: emailFrom,
          replyTo,
          ehloDomain,
          message,
        });
      },
    };
  }

  return null;
}
