import nodemailer, { type Transporter } from 'nodemailer';
import { getSmtpConfig } from './smtpConfig.ts';
import { getAppUrl } from './oauthHelpers.ts';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createTransporter(): { transporter: Transporter; fromEmail: string } | null {
  const config = getSmtpConfig();
  if (!config) return null;

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    requireTLS: config.port === 587,
    auth: {
      user: config.username,
      pass: config.password,
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return { transporter, fromEmail: config.fromEmail };
}

export async function verifySmtpConnection(): Promise<{ ok: boolean; error?: string }> {
  const created = createTransporter();
  if (!created) {
    return { ok: false, error: 'SMTP_NOT_CONFIGURED' };
  }
  try {
    await created.transporter.verify();
    return { ok: true };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : 'SMTP_VERIFY_FAILED';
    return { ok: false, error: code };
  }
}

export async function sendVerificationEmail(params: {
  to: string;
  fullName: string;
  rawToken: string;
}): Promise<{ sent: boolean; reason?: string }> {
  const created = createTransporter();
  if (!created) {
    return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  }

  const appUrl = getAppUrl();
  const verifyUrl = `${appUrl}/?verify_token=${encodeURIComponent(params.rawToken)}`;
  const safeName = escapeHtml(params.fullName || 'there');
  const safeUrl = escapeHtml(verifyUrl);

  const textBody = [
    `Hello ${params.fullName || 'there'},`,
    '',
    'Thank you for creating a MedGuard AI account. Please verify your email address by opening the link below:',
    '',
    verifyUrl,
    '',
    'This verification link expires in 24 hours and can only be used once.',
    'If you did not create a MedGuard AI account, you can safely ignore this email.',
  ].join('\n');

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#F4F8FA;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0F1F2E;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE4EA;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:28px 32px 12px;">
        <p style="margin:0;font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0B6E75;">MedGuard AI</p>
        <h1 style="margin:10px 0 0;font-size:22px;line-height:1.3;color:#0F1F2E;">Verify your email address</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:8px 32px 24px;font-size:15px;line-height:1.6;color:#3D5163;">
        <p style="margin:0 0 16px;">Hello ${safeName},</p>
        <p style="margin:0 0 22px;">Please confirm your email address to activate your MedGuard AI account.</p>
        <p style="margin:0 0 24px;">
          <a href="${safeUrl}" style="display:inline-block;padding:12px 24px;background:#0B6E75;color:#FFFFFF;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px;">Verify Email Address</a>
        </p>
        <p style="margin:0 0 8px;font-size:12px;color:#5B6E80;">If the button does not work, copy and paste this link into your browser:</p>
        <p style="margin:0 0 20px;font-size:12px;word-break:break-all;color:#0B6E75;">${safeUrl}</p>
        <p style="margin:0;font-size:12px;color:#64748B;">This link expires in 24 hours and can only be used once. If you did not create this account, you can ignore this message.</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  try {
    await created.transporter.sendMail({
      from: `MedGuard AI <${created.fromEmail}>`,
      to: params.to,
      subject: 'Verify your MedGuard AI email address',
      text: textBody,
      html: htmlBody,
    });
    return { sent: true };
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'SMTP_SEND_FAILED';
    console.error(`[smtp] verification email failed (${code})`);
    return { sent: false, reason: code };
  }
}

export async function sendPasswordResetEmail(params: {
  to: string;
  fullName: string;
  rawToken: string;
  baseUrl?: string;
}): Promise<{ sent: boolean; reason?: string }> {
  const created = createTransporter();
  if (!created) {
    return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  }

  const appUrl = (params.baseUrl || getAppUrl()).replace(/\/+$/, '');
  const resetUrl = `${appUrl}/?reset_token=${encodeURIComponent(params.rawToken)}`;
  const safeName = escapeHtml(params.fullName || 'there');
  const safeUrl = escapeHtml(resetUrl);

  const textBody = [
    `Hello ${params.fullName || 'there'},`,
    '',
    'We received a request to reset the password for your MedGuard AI account.',
    'Open the link below to create a new password:',
    '',
    resetUrl,
    '',
    'This link expires in 30 minutes and can only be used once.',
    'If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.',
  ].join('\n');

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#EEF4FB;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0B2545;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE7F5;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:28px 32px 16px;background:linear-gradient(135deg,#0B2F63 0%,#1652B8 60%,#0A7F8A 100%);">
        <p style="margin:0;font-size:13px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#99F6E4;">MEDGUARD AI</p>
        <h1 style="margin:10px 0 0;font-size:22px;line-height:1.3;color:#FFFFFF;">Reset your password</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 32px 28px;font-size:15px;line-height:1.6;color:#334E68;">
        <p style="margin:0 0 16px;">Hello ${safeName},</p>
        <p style="margin:0 0 22px;">We received a request to reset the password for your MedGuard AI account. Click the button below to choose a new password.</p>
        <p style="margin:0 0 24px;">
          <a href="${safeUrl}" style="display:inline-block;padding:13px 28px;background:#1652B8;color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:600;font-size:14px;">Reset Password</a>
        </p>
        <p style="margin:0 0 8px;font-size:12px;color:#5B6E84;">If the button does not work, copy and paste this link into your browser:</p>
        <p style="margin:0 0 20px;font-size:12px;word-break:break-all;color:#1652B8;">${safeUrl}</p>
        <div style="margin:0;padding:14px 16px;background:#F4F8FD;border:1px solid #DCE7F5;border-radius:12px;font-size:12px;line-height:1.55;color:#48607D;">
          <p style="margin:0 0 6px;"><strong>Expires in 30 minutes:</strong> For your security, this reset link expires 30 minutes after it was sent and can only be used once.</p>
          <p style="margin:0;">If you did not request this password reset, you can safely ignore this email. Your current password will not change.</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 32px;background:#F8FBFF;border-top:1px solid #E6EEF7;font-size:11px;color:#7A8CA3;">
        MedGuard AI · Your Health. Your Medicines. Our Intelligence.
      </td>
    </tr>
  </table>
</body>
</html>`;

  try {
    await created.transporter.sendMail({
      from: `MedGuard AI <${created.fromEmail}>`,
      to: params.to,
      subject: 'Reset Your MedGuard AI Password',
      text: textBody,
      html: htmlBody,
    });
    return { sent: true };
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'SMTP_SEND_FAILED';
    console.error(`[smtp] password reset email failed (${code})`);
    return { sent: false, reason: code };
  }
}
