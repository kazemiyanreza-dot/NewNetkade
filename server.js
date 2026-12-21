const express = require('express');
const helmet = require('helmet');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', app: 'netkade-accounting' });
});

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>نتکده</title><body style="font-family:Tahoma,sans-serif;background:#f3f6fb;padding:40px;color:#172554"><h1>نرم‌افزار حسابداری نتکده</h1><p>برنامه با موفقیت روی سرور اجرا شده است.</p></body></html>`);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Netkade is listening on port ${PORT}`);
});
