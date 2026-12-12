import nodemailer from 'nodemailer';

/** Removes CR and LF so a value can never start a new header line. */
function oneLine(s, replacement) {
  return String(s ?? '').replace(/[\r\n]+/g, replacement);
}

function smtpOptions(smtp) {
  const options = { host: smtp.host, port: smtp.port, secure: smtp.port === 465 };
  if (smtp.user !== null) options.auth = { user: smtp.user, pass: smtp.pass ?? '' };
  return options;
}

function body(row, name, email) {
  const date = Number.isFinite(row.created_at) ? new Date(row.created_at).toISOString() : '';
  return [
    `Proje / Project: ${row.project ?? ''}`,
    `Ad / Name: ${name}`,
    `E-posta / E-mail: ${email}`,
    `Dil / Language: ${row.lang ?? ''}`,
    `Tarih / Date: ${date}`,
    `IP: ${row.ip ?? ''}`,
    `No / ID: ${row.id ?? ''}`,
    '',
    String(row.message ?? ''),
    '',
  ].join('\n');
}

/**
 * Notification mailer. `send(row)` resolves when the message was handed to
 * the SMTP server and rejects on failure; it is a resolving no-op when SMTP
 * is not configured. `transport` (optional) replaces the SMTP transport
 * options or object passed to nodemailer, for tests.
 */
export function createMailer(config, { transport } = {}) {
  if (config.smtp === null) {
    return { send: async () => {} };
  }
  const transporter = nodemailer.createTransport(transport ?? smtpOptions(config.smtp));
  const from = config.smtp.from ?? config.smtp.user ?? config.notifyEmail;
  return {
    async send(row) {
      const name = oneLine(row.name, ' ').trim();
      const email = oneLine(row.email, '').trim();
      const project = oneLine(row.project ?? config.projectName, ' ').trim();
      await transporter.sendMail({
        from,
        to: config.notifyEmail,
        replyTo: email,
        subject: `[${project}] Yeni form: ${name}`,
        text: body(row, name, email),
      });
    },
  };
}
