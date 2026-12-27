// Formulario de contacto de emlab.ch. Sustituye a FormSubmit (27-12-2026).
// 1) Envía el mensaje a info@estebanmarco.ch por el SMTP de Infomaniak (si hay SMTP_PASS).
// 2) Lo guarda siempre en Supabase (tabla public.web_contactos del CRM), para que no se pierda
//    aunque falle el correo. Si las dos cosas fallan responde 500 y la web enseña el aviso de error.
// Variables en Vercel: SMTP_USER, SMTP_PASS, SUPABASE_URL, SUPABASE_KEY (clave publicable, solo inserta).
const nodemailer = require('nodemailer');

const TO = process.env.CONTACT_TO || 'info@estebanmarco.ch';
const SMTP_USER = process.env.SMTP_USER || 'info@estebanmarco.ch';
const SMTP_PASS = process.env.SMTP_PASS || '';
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || '';

const clean = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/[\r\n]+/g, ' ');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function sendMail(m) {
  if (!SMTP_PASS) return false;
  const tr = nodemailer.createTransport({
    host: 'mail.infomaniak.com', port: 465, secure: true,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 8000,
  });
  const lines = [
    ['Name', m.nombre], ['E-mail', m.email], ['Company / website', m.empresa || '-'],
    ['Language', m.idioma || '-'], ['Page', m.pagina || '-'],
  ];
  await tr.sendMail({
    from: `"emlab.ch" <${SMTP_USER}>`,
    to: TO,
    replyTo: { name: m.nombre, address: m.email },
    subject: `emlab.ch: ${m.nombre}${m.empresa ? ' (' + m.empresa + ')' : ''}`,
    text: lines.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\n${m.mensaje}\n`,
    html: `<table cellpadding="6" style="font:14px Arial,sans-serif;border-collapse:collapse">${lines
      .map(([k, v]) => `<tr><td style="color:#777">${k}</td><td>${esc(v)}</td></tr>`).join('')}</table>` +
      `<p style="font:15px/1.6 Arial,sans-serif;white-space:pre-wrap;margin-top:16px">${esc(m.mensaje)}</p>`,
  });
  return true;
}

async function save(m, enviado) {
  if (!SB_URL || !SB_KEY) return false;
  const r = await fetch(`${SB_URL}/rest/v1/web_contactos`, {
    method: 'POST',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ ...m, empresa: m.empresa || null, correo_enviado: enviado }),
  });
  if (!r.ok) throw new Error('supabase ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return true;
}

module.exports = async (req, res) => {
  const wantsJson = /json/.test(req.headers.accept || '') || /json/.test(req.headers['content-type'] || '');
  const reply = (code, ok) => {
    res.setHeader('Cache-Control', 'no-store');
    if (wantsJson) return res.status(code).json({ ok });
    res.status(code).setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(ok
      ? '<p>Thank you. Your message has been sent.</p><p><a href="/">emlab.ch</a></p>'
      : '<p>That did not work. Please write to info@estebanmarco.ch.</p><p><a href="/">emlab.ch</a></p>');
  };
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return reply(405, false); }

  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  // trampa para robots: el campo oculto viene relleno. Se contesta «ok» sin hacer nada.
  if (clean(b._honey, 50)) return reply(200, true);

  const m = {
    nombre: oneLine(b.name, 200),
    email: oneLine(b.email, 254),
    empresa: oneLine(b.company, 300),
    mensaje: clean(b.message, 5000),
    idioma: oneLine(b.lang, 5),
    pagina: oneLine(req.headers.referer, 300),
  };
  if (!m.nombre || !m.mensaje || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.email)) return reply(400, false);

  let enviado = false, guardado = false;
  try { enviado = await withTimeout(sendMail(m), 9000); } catch (e) { console.error('contact: correo', e.message); }
  try { guardado = await withTimeout(save(m, enviado), 6000); } catch (e) { console.error('contact: guardar', e.message); }
  if (!enviado && !guardado) return reply(500, false);
  if (!enviado) console.warn('contact: guardado en Supabase pero SIN correo');
  return reply(200, true);
};
