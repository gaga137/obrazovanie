require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 3000;
const LEADS_FILE = path.join(__dirname, 'leads.csv');
const MATERIALS_FILE = path.join(__dirname, 'materials.json');
const tokens = new Map();

app.use(express.json({ limit: '10kb' }));
app.use(express.static(__dirname));

// Транспорт для писем
const mailer = nodemailer.createTransport({
host: process.env.SMTP_HOST,
port: Number(process.env.SMTP_PORT || 587),
secure: String(process.env.SMTP_SECURE) === 'true',
auth: {
user: process.env.SMTP_USER,
pass: process.env.SMTP_PASS
}
});

function csvEscape(v) {
return '"' + String(v ?? '').replace(/"/g, '""') + '"';
}

function saveLead(row) {
const isNew = !fs.existsSync(LEADS_FILE);
const header = ['Дата', 'Имя', 'E-mail', 'Действие', 'ID материала', 'Материал', 'Токен', 'IP']
.map(csvEscape).join(',') + '\n';
const line = row.map(csvEscape).join(',') + '\n';
if (isNew) fs.writeFileSync(LEADS_FILE, header, 'utf8');
fs.appendFileSync(LEADS_FILE, line, 'utf8');
}

function loadMaterials() {
try {
return JSON.parse(fs.readFileSync(MATERIALS_FILE, 'utf8'));
} catch {
return [];
}
}

// Отправка письма (не блокирует ответ пользователю)
async function sendMail({ to, subject, html }) {
if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
console.log('[mail] SMTP не настроен, письмо не отправлено:', subject);
return;
}
try {
await mailer.sendMail({
from: `"EduLib" <${process.env.SMTP_USER}>`,
to,
subject,
html
});
console.log('[mail] отправлено:', to, subject);
} catch (err) {
console.error('[mail] ошибка:', err.message);
}
}

app.post('/api/lead', (req, res) => {
const { action, name, email, material_id, material_title } = req.body || {};
const cleanName = String(name || '').trim();
const cleanEmail = String(email || '').trim();

if (cleanName.length < 2) {
return res.status(400).json({ ok: false, error: 'Укажите имя (минимум 2 символа)' });
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
return res.status(400).json({ ok: false, error: 'Некорректный e-mail' });
}
if (!['download', 'webinar'].includes(action)) {
return res.status(400).json({ ok: false, error: 'Неизвестное действие' });
}

const token = crypto.randomBytes(16).toString('hex');
const expires = Date.now() + 30 * 60 * 1000;

if (action === 'download') {
tokens.set(token, { id: String(material_id || '1'), expires });
}

saveLead([
new Date().toISOString(),
cleanName,
cleanEmail,
action,
material_id || '',
material_title || '',
token,
req.ip || ''
]);

const baseUrl = `${req.protocol}://${req.get('host')}`;

// Письмо пользователю
if (action === 'download') {
const link = `${baseUrl}/download/${encodeURIComponent(material_id || '1')}?token=${token}`;
sendMail({
to: cleanEmail,
subject: 'Ваш материал из EduLib',
html: `
<p>Здравствуйте, ${cleanName}!</p>
<p>Вы запросили материал: <b>${material_title || 'Учебный материал'}</b>.</p>
<p>Скачать файл можно по ссылке (действует 30 минут):</p>
<p><a href="${link}">${link}</a></p>
<p>С уважением,<br>Библиотека EduLib</p>
`
});
} else {
sendMail({
to: cleanEmail,
subject: 'Вы записаны на вебинар EduLib',
html: `
<p>Здравствуйте, ${cleanName}!</p>
<p>Вы успешно записаны на вебинар: <b>${material_title || 'Вебинар'}</b>.</p>
<p>Ссылка на подключение придёт отдельным письмом перед началом.</p>
<p>С уважением,<br>Библиотека EduLib</p>
`
});
}

// Уведомление администратору
if (process.env.ADMIN_EMAIL) {
sendMail({
to: process.env.ADMIN_EMAIL,
subject: `Новая заявка: ${action}`,
html: `
<p>Новая заявка на сайте EduLib.</p>
<ul>
<li><b>Имя:</b> ${cleanName}</li>
<li><b>E-mail:</b> ${cleanEmail}</li>
<li><b>Действие:</b> ${action}</li>
<li><b>Материал:</b> ${material_title || '-'}</li>
<li><b>ID:</b> ${material_id || '-'}</li>
<li><b>Время:</b> ${new Date().toLocaleString('ru-RU')}</li>
</ul>
`
});
}

res.json({ ok: true, token, message: 'Заявка сохранена' });
});

function makeSimplePdf(title) {
const text = `EduLib - Biblioteka uchebnyh materialov\n\nMaterial: ${title}\n\nVy uspeshno poluchili dostup k uchebnomu materialu.\nSpasibo za registraciyu!`;
const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const lines = escaped.split('\n');

let content = 'BT\n/F1 14 Tf\n50 750 Td\n';
lines.forEach((line, i) => {
if (i > 0) content += '0 -22 Td\n';
content += `(${line}) Tj\n`;
});
content += 'ET';

const objects = [
'<< /Type /Catalog /Pages 2 0 R >>',
'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`
];

let pdf = '%PDF-1.4\n';
const offsets = [0];
objects.forEach((obj, i) => {
offsets[i + 1] = Buffer.byteLength(pdf, 'latin1');
pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
});

const xrefPos = Buffer.byteLength(pdf, 'latin1');
pdf += `xref\n0 ${objects.length + 1}\n`;
pdf += '0000000000 65535 f \n';
for (let i = 1; i <= objects.length; i++) {
pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
}
pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
return Buffer.from(pdf, 'latin1');
}

app.get('/download/:id', (req, res) => {
const { id } = req.params;
const { token } = req.query;
const rec = tokens.get(String(token));

if (!rec || rec.expires < Date.now() || rec.id !== String(id)) {
return res.status(403).send('Доступ запрещён: неверный или просроченный токен.');
}

const materials = loadMaterials();
const found = materials.find(m => String(m.id) === String(id));
const rawTitle = found ? found.title : 'EduLib Material';
const asciiTitle = rawTitle.replace(/[^\x20-\x7E]/g, '?');

const pdf = makeSimplePdf(asciiTitle);
res.setHeader('Content-Type', 'application/pdf');
res.setHeader('Content-Disposition', `attachment; filename="EduLib_material_${id}.pdf"`);
res.setHeader('Content-Length', pdf.length);
res.send(pdf);
});

app.listen(PORT, () => {
console.log(`EduLib server: http://localhost:${PORT}`);
});